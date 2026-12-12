using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media.Imaging;
using Forms = System.Windows.Forms;

public sealed class AgentSettings {
 public string Provider = "DeepSeek", BaseUrl = "https://api.deepseek.com", Model = "deepseek-flash", EdaCli = "", Workspace = "", EncryptedKey = "";
 public bool RememberKey = false;
 public bool ShowEdaWindows = false;
}
public sealed class PartRow { public string Reference { get; set; } public string Current { get; set; } public string Target { get; set; } }
public sealed class RevisionRow { public string Label { get; set; } public string Before { get; set; } public string After { get; set; } public string Changes { get; set; } }

public sealed class HardwareAgent {
 readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16000000 };
 readonly string root, profile, settingsFile;
 AgentSettings settings;
 string sessionKey = "", baseline = "", planFolder = "", digest = "", currentDesign = "", currentFolder = "", resumeFolder = "", operation = "", edaSuggestion = "";
 Window window; Process worker; StreamWriter input;
 bool busy, receivedResult, settingInput, closeAfterStop;
 TextBox requirement, details, log; TextBlock stageTitle, stageText, summary, environment, baselineLabel;
 ComboBox kind; CheckBox approval; DataGrid parts; ProgressBar progress;

 [STAThread] public static void Main(string[] args) {
  try { new HardwareAgent(args).Run(); }
  catch (Exception error) { MessageBox.Show(error.Message, "硬件设计 Agent", MessageBoxButton.OK, MessageBoxImage.Error); }
 }
 HardwareAgent(string[] args) {
  root = AppDomain.CurrentDomain.BaseDirectory;
  profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HardwareDesignAgent");
  string requestedWorkspace = "";
  for (int i=0;i<args.Length;i++) {
   if (args[i]=="--profile" && i+1<args.Length) profile=Path.GetFullPath(args[++i]);
   else if (args[i]=="--workspace" && i+1<args.Length) requestedWorkspace=Path.GetFullPath(args[++i]);
  }
  Directory.CreateDirectory(profile); settingsFile=Path.Combine(profile,"settings.json");
  settings=File.Exists(settingsFile) ? json.Deserialize<AgentSettings>(File.ReadAllText(settingsFile,Encoding.UTF8)) : new AgentSettings();
  if(settings==null)settings=new AgentSettings();
  if(!String.IsNullOrEmpty(requestedWorkspace))settings.Workspace=requestedWorkspace;
  if(String.IsNullOrEmpty(settings.Workspace))settings.Workspace=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),"HardwareDesignAgent");
  if(settings.RememberKey && !String.IsNullOrEmpty(settings.EncryptedKey)) {
   try { sessionKey=Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(settings.EncryptedKey),null,DataProtectionScope.CurrentUser)); }
   catch { settings.EncryptedKey=""; settings.RememberKey=false; }
  }
 }
 T Control<T>(string name) where T:class { return window.FindName(name) as T; }
 static string Text(Dictionary<string,object> data,string key) { object value; return data.TryGetValue(key,out value)&&value!=null?Convert.ToString(value):""; }
 static object[] Array(Dictionary<string,object> data,string key) {
  object value;if(!data.TryGetValue(key,out value)||!(value is IEnumerable)||value is string)return new object[0];
  var items=new List<object>();foreach(var item in (IEnumerable)value)items.Add(item);return items.ToArray();
 }
 static bool Flag(Dictionary<string,object> data,string key) { object value;return data.TryGetValue(key,out value)&&value is bool&&(bool)value; }
 string Kind { get { return kind.SelectedIndex==1?"revision":"new"; } }
 void Post(Action action) { if(window!=null&&!window.Dispatcher.HasShutdownStarted)window.Dispatcher.BeginInvoke(action); }
 void Run() {
  Application app=new Application();
  using(var stream=File.OpenRead(Path.Combine(root,"ui","MainWindow.xaml")))window=(Window)XamlReader.Load(stream);
  requirement=Control<TextBox>("RequirementBox"); details=Control<TextBox>("PlanDetails");log=Control<TextBox>("LogBox");
  stageTitle=Control<TextBlock>("StageTitle");stageText=Control<TextBlock>("StageText");summary=Control<TextBlock>("ResultSummary");
  environment=Control<TextBlock>("EnvironmentText");baselineLabel=Control<TextBlock>("BaselineLabel");kind=Control<ComboBox>("KindBox");
  approval=Control<CheckBox>("ApprovalBox");parts=Control<DataGrid>("PartsGrid");progress=Control<ProgressBar>("BusyBar");
  Control<Button>("PlanButton").Click+=(s,e)=>StartPlan();
  Control<Button>("ExecuteButton").Click+=(s,e)=>StartApply();
  Control<Button>("CancelButton").Click+=(s,e)=>Cancel();
  Control<Button>("SettingsButton").Click+=(s,e)=>ShowSettings();
  Control<Button>("ExampleButton").Click+=(s,e)=>Start(new Dictionary<string,object>{{"operation","example"},{"kind",Kind},{"example","normal"}});
  Control<Button>("TestPointButton").Click+=(s,e)=>Start(new Dictionary<string,object>{{"operation","example"},{"kind",Kind},{"example","test-point"}});
  Control<Button>("MissingButton").Click+=(s,e)=>Start(new Dictionary<string,object>{{"operation","example"},{"kind",Kind},{"example",Kind=="new"?"missing":"unsupported"}});
  Control<Button>("ViewExampleButton").Click+=(s,e)=>LoadDesign(Path.Combine(root,"app","eda-generation","examples","rc-generated"));
  Control<Button>("LoadButton").Click+=(s,e)=>ChooseDesign(false);
  Control<Button>("LoadPlanButton").Click+=(s,e)=> {
   var file=new Microsoft.Win32.OpenFileDialog{Title="打开已保存的计划",Filter="计划记录|desktop-plan.json"};
   if(file.ShowDialog(window)==true)Start(new Dictionary<string,object>{{"operation","review"},{"planFolder",Path.GetDirectoryName(file.FileName)}});
  };
  Control<Button>("LoadRunButton").Click+=(s,e)=> {
   var file=new Microsoft.Win32.OpenFileDialog{Title="打开生成任务",Filter="生成任务记录|task.json",CheckFileExists=true};
   if(file.ShowDialog(window)!=true)return;
   var run=Path.Combine(Path.GetDirectoryName(file.FileName),"engineering");
   Start(new Dictionary<string,object>{{"operation","inspect-run"},{"runFolder",run}});
  };
  Control<Button>("ChooseBaselineButton").Click+=(s,e)=>ChooseDesign(true);
  Control<Button>("OpenEdaButton").Click+=(s,e)=>Start(new Dictionary<string,object>{{"operation","open"},{"design",currentDesign}});
  Control<Button>("FolderButton").Click+=(s,e)=> { if(Directory.Exists(currentFolder))Process.Start("explorer.exe",Quote(currentFolder)); };
  Control<Button>("ResumeButton").Click+=(s,e)=>Start(new Dictionary<string,object>{{"operation","resume"},{"runFolder",resumeFolder}});
  requirement.TextChanged+=(s,e)=> { if(!settingInput)ClearPlan(); };
  kind.SelectionChanged+=(s,e)=> {
   if(window==null)return;
   ClearPlan();
   var visibility=Kind=="revision"?Visibility.Visible:Visibility.Collapsed;
   Control<StackPanel>("BaselinePanel").Visibility=visibility;
   Control<Button>("TestPointButton").Visibility=visibility;
  };
  approval.Checked+=(s,e)=>UpdateButtons();approval.Unchecked+=(s,e)=>UpdateButtons();
  window.Closing+=(s,e)=> { if(busy){e.Cancel=true;closeAfterStop=true;Cancel();stageText.Text="正在停止当前任务，清理完成后关闭窗口。";} };
  window.ContentRendered+=(s,e)=>Start(new Dictionary<string,object>{{"operation","check"}});
  app.Run(window);
 }
 void ClearPlan() {
  planFolder="";digest="";approval.IsChecked=false;approval.IsEnabled=false;
  resumeFolder="";Control<Button>("ResumeButton").Visibility=Visibility.Collapsed;
  parts.ItemsSource=null;Control<TextBlock>("PlanRequirement").Text="计划将在此列出器件、目标值、连接与保留约束。";details.Text="";
  ShowRevisionComparison(null);
  UpdateButtons();
 }
 void UpdateButtons() {
  if(window==null)return;
  foreach(string name in new[]{"PlanButton","SettingsButton","ExampleButton","TestPointButton","MissingButton","ViewExampleButton","LoadButton","LoadPlanButton","ChooseBaselineButton","LoadRunButton","ResumeButton"})Control<Button>(name).IsEnabled=!busy;
  requirement.IsEnabled=!busy;kind.IsEnabled=!busy;
  Control<Button>("CancelButton").IsEnabled=busy&&(operation=="plan"||operation=="apply"||operation=="resume");
  Control<Button>("ExecuteButton").IsEnabled=!busy&&!String.IsNullOrEmpty(digest)&&approval.IsChecked==true;
  Control<Button>("OpenEdaButton").IsEnabled=!busy&&!String.IsNullOrEmpty(currentDesign);
  Control<Button>("FolderButton").IsEnabled=!busy&&Directory.Exists(currentFolder);
  approval.IsEnabled=!busy&&!String.IsNullOrEmpty(digest);
 }
 void StartPlan() {
  if(String.IsNullOrWhiteSpace(requirement.Text)){stageText.Text="请先填写需求，或载入示例后修改。";return;}
  if(Kind=="revision"&&String.IsNullOrEmpty(baseline)){stageText.Text="请先选择已有设计，或载入 RC 示例。";return;}
  ClearPlan();Start(new Dictionary<string,object>{{"operation","plan"},{"kind",Kind},{"requirement",requirement.Text},{"baseline",baseline}});
 }
 void StartApply() {
  if(approval.IsChecked!=true||String.IsNullOrEmpty(digest))return;
  Start(new Dictionary<string,object>{{"operation","apply"},{"planFolder",planFolder},{"digest",digest}});
 }
 void LoadDesign(string path) { Start(new Dictionary<string,object>{{"operation","load"},{"design",path}}); }
 void ChooseDesign(bool forBaseline) {
  var dialog=new Microsoft.Win32.OpenFileDialog { Title="选择本应用保存的设计",Filter="设计记录 (design.json)|design.json",CheckFileExists=true };
  if(dialog.ShowDialog(window)!=true)return;
  if(forBaseline){baseline=Path.GetDirectoryName(dialog.FileName);baselineLabel.Text=baseline;ClearPlan();}
  else LoadDesign(dialog.FileName);
 }
 static string Quote(string value) {
  var text=new StringBuilder("\"");int slashes=0;
  foreach(char item in value){if(item=='\\'){slashes++;continue;}if(item=='"')text.Append('\\',slashes*2+1);else text.Append('\\',slashes);text.Append(item);slashes=0;}
  text.Append('\\',slashes*2);return text.Append('"').ToString();
 }
 void AddLog(string text) {
  if(log.Text.Length>70000)log.Text=log.Text.Substring(log.Text.Length-40000);
  log.AppendText(DateTime.Now.ToString("HH:mm:ss")+"  "+text+Environment.NewLine);log.ScrollToEnd();
 }
 void Start(Dictionary<string,object> request) {
  if(busy)return;
  try {
   request["workspace"]=settings.Workspace;
   operation=Text(request,"operation");busy=true;receivedResult=false;progress.Visibility=Visibility.Visible;
   stageTitle.Text=operation=="plan"?"正在规划设计":operation=="apply"||operation=="resume"?"正在生成并检查工程":"正在读取";
   stageText.Text="任务进行中，运行记录会显示实际步骤。";UpdateButtons();
   var info=new ProcessStartInfo { FileName=Path.Combine(root,"runtime","node.exe"),Arguments=Quote(Path.Combine(root,"app","desktop","bridge.ts")),
    WorkingDirectory=Path.Combine(root,"app"),UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
    StandardOutputEncoding=new UTF8Encoding(false),StandardErrorEncoding=new UTF8Encoding(false) };
   info.EnvironmentVariables.Remove("NODE_OPTIONS");
   info.EnvironmentVariables.Remove("EDA_AGENT_CANCEL_FILE");
   if(!String.IsNullOrWhiteSpace(settings.EdaCli))info.EnvironmentVariables["LCEDA_CLI"]=settings.EdaCli;
   info.EnvironmentVariables["LCEDA_SHOW_WINDOWS"]=settings.ShowEdaWindows?"1":"0";
   if(settings.Provider=="DeepSeek") {
    info.EnvironmentVariables.Remove("EDA_AGENT_BASE_URL");info.EnvironmentVariables.Remove("EDA_AGENT_API_KEY");info.EnvironmentVariables.Remove("EDA_AGENT_MODEL");
    if(!String.IsNullOrEmpty(sessionKey))info.EnvironmentVariables["DEEPSEEK_API_KEY"]=sessionKey;
   } else {
    string inheritedBase=Environment.GetEnvironmentVariable("EDA_AGENT_BASE_URL")??"";
    string inheritedKey=inheritedBase.TrimEnd('/')==settings.BaseUrl.TrimEnd('/')?(Environment.GetEnvironmentVariable("EDA_AGENT_API_KEY")??""):"";
    info.EnvironmentVariables["EDA_AGENT_BASE_URL"]=settings.BaseUrl;info.EnvironmentVariables["EDA_AGENT_MODEL"]=settings.Model;
    info.EnvironmentVariables["EDA_AGENT_API_KEY"]=String.IsNullOrEmpty(sessionKey)?inheritedKey:sessionKey;
    info.EnvironmentVariables.Remove("DEEPSEEK_API_KEY");
   }
   worker=new Process { StartInfo=info,EnableRaisingEvents=true };
   worker.OutputDataReceived+=(s,e)=> { if(e.Data!=null)Post(()=>ReadEvent(e.Data)); };
   worker.ErrorDataReceived+=(s,e)=> { if(e.Data!=null)Post(()=>AddLog(e.Data)); };
   var running=worker;
   worker.Exited+=(s,e)=>System.Threading.ThreadPool.QueueUserWorkItem(delegate {
    running.WaitForExit();Post(()=> { busy=false;progress.Visibility=Visibility.Collapsed;UpdateButtons();
     if(!receivedResult){stageTitle.Text="任务未完成";stageText.Text="工作进程已退出，请查看运行记录。";}
     if(closeAfterStop)window.Close();
    });
   });
   worker.Start();worker.BeginOutputReadLine();worker.BeginErrorReadLine();
   input=new StreamWriter(worker.StandardInput.BaseStream,new UTF8Encoding(false)){AutoFlush=true};input.WriteLine(json.Serialize(request));
  } catch(Exception error){busy=false;progress.Visibility=Visibility.Collapsed;stageTitle.Text="无法启动任务";stageText.Text=error.Message;AddLog(error.Message);UpdateButtons();}
 }
 void Cancel() {
  if(!busy||input==null)return;
  try { input.WriteLine("{\"operation\":\"cancel\"}");stageText.Text="正在停止，等待当前 EDA 操作结束并保留工程。";Control<Button>("CancelButton").IsEnabled=false; }
  catch(Exception error){AddLog(error.Message);}
 }
 void ReadEvent(string line) {
  try {
   var item=json.Deserialize<Dictionary<string,object>>(line);
   if(Text(item,"type")=="progress"){string message=Text(item,"message");AddLog(message);stageText.Text=message;return;}
   if(Text(item,"type")!="finished")return;
   receivedResult=true;var data=item["data"] as Dictionary<string,object>;if(data==null)return;
   string status=Text(data,"status");AddLog("状态："+status);
   if(operation=="check") {
    edaSuggestion=Text(data,"edaSuggestion");
    environment.Text=Text(data,"modelMessage")+"\n"+Text(data,"edaMessage");
    stageTitle.Text="从一个明确的需求开始";stageText.Text=Text(data,"edaMessage");return;
   }
   if(operation=="example") {
    settingInput=true;requirement.Text=Text(data,"requirement");settingInput=false;ClearPlan();
    if(Kind=="revision"){baseline=Text(data,"baseline");baselineLabel.Text="已选择 RC 示例设计";}
    stageTitle.Text="示例需求已填入";stageText.Text="可先修改需求，再生成设计计划。";return;
   }
   if(!String.IsNullOrEmpty(Text(data,"folder")))currentFolder=Text(data,"folder");
   if(status=="pending_review") {
    resumeFolder="";Control<Button>("ResumeButton").Visibility=Visibility.Collapsed;
    if(operation=="review") {
     settingInput=true;kind.SelectedIndex=Text(data,"kind")=="revision"?1:0;requirement.Text=Text(data,"requirement");settingInput=false;
     baseline=Text(data,"baseline");baselineLabel.Text=baseline;
    }
    planFolder=Text(data,"planFolder");digest=Text(data,"digest");approval.IsChecked=false;
    Control<TextBlock>("PlanRequirement").Text=Text(data,"requirement");details.Text=Text(data,"details");
    var rows=new List<PartRow>();foreach(object value in Array(data,"parts")){var row=value as Dictionary<string,object>;if(row!=null)rows.Add(new PartRow{Reference=Text(row,"Reference"),Current=Text(row,"Current"),Target=Text(row,"Target")});}
    parts.ItemsSource=rows;Control<TabControl>("WorkTabs").SelectedIndex=0;
    stageTitle.Text="请核对设计计划";stageText.Text="确认目标值、料号、连接和保留约束后，再执行工程操作。";
   } else if(status=="recoverable") {
    settingInput=true;kind.SelectedIndex=0;requirement.Text=Text(data,"requirement");settingInput=false;ClearPlan();
    Control<TextBlock>("PlanRequirement").Text=Text(data,"requirement");details.Text=Text(data,"details");
    resumeFolder=Text(data,"runFolder");Control<Button>("ResumeButton").Visibility=Visibility.Visible;
    Control<TabControl>("WorkTabs").SelectedIndex=0;
    stageTitle.Text="可以继续生成";stageText.Text=Text(data,"message");
   } else if((operation=="load"||operation=="open"||operation=="inspect-run"||status=="pass")&&!String.IsNullOrEmpty(Text(data,"design"))) {
    currentDesign=Text(data,"design");currentFolder=currentDesign;summary.Text=Text(data,"summary");
    LoadImage("SchematicImage",Text(data,"schematicImage"));LoadImage("PcbImage",Text(data,"pcbImage"));
    stageTitle.Text=operation=="load"||operation=="inspect-run"?"已读取保存的设计":operation=="open"?"工程已在嘉立创打开":"本例检查通过";
    stageText.Text=status=="indeterminate"?"设计需要重新核对，以下为已保存的检查记录。":operation=="load"?"当前展示所选设计的已保存记录。":"可查看图纸、制造资料和逐项检查记录。";
    var comparison=data.ContainsKey("comparison")?data["comparison"] as Dictionary<string,object>:null;
    ShowRevisionComparison(comparison);
    if(comparison==null)Control<TabControl>("WorkTabs").SelectedIndex=2;
    Control<Button>("ResumeButton").Visibility=Visibility.Collapsed;
    if(operation!="load"&&operation!="open"){baseline=currentDesign;baselineLabel.Text=baseline;digest="";planFolder="";approval.IsChecked=false;}
   } else {
    var questions=Array(data,"questions");var messages=new List<string>();foreach(var question in questions)messages.Add(Convert.ToString(question));
    stageTitle.Text=status=="cancelled"?"任务已停止":status=="indeterminate"?"需要补充或核对":"任务未完成";
    stageText.Text=messages.Count>0?String.Join("\n",messages):Text(data,"message");
    if(messages.Count>0){details.Text=String.Join("\n\n",messages);Control<TabControl>("WorkTabs").SelectedIndex=0;}
    resumeFolder=Text(data,"runFolder");Control<Button>("ResumeButton").Visibility=Flag(data,"canResume")?Visibility.Visible:Visibility.Collapsed;
   }
  } catch(Exception error){AddLog("消息读取失败："+error.Message);}
 }
 void ShowRevisionComparison(Dictionary<string,object> comparison) {
  var tab=Control<TabItem>("RevisionComparisonTab");
  var grid=Control<DataGrid>("RevisionComparisonGrid");
  var tabs=Control<TabControl>("WorkTabs");
  if(comparison==null){
   if(tabs.SelectedItem==tab)tabs.SelectedIndex=0;
   tab.Visibility=Visibility.Collapsed;grid.ItemsSource=null;return;
  }
  var rows=new List<RevisionRow>();
  foreach(var value in Array(comparison,"rows")){
   var row=value as Dictionary<string,object>;
   if(row!=null)rows.Add(new RevisionRow{Label=Text(row,"label"),Before=Text(row,"before"),After=Text(row,"after"),Changes=Text(row,"changes")});
  }
  grid.ItemsSource=rows;
  Control<TextBlock>("RevisionComparisonStatus").Text=Text(comparison,"status")=="verified"
   ?"改版结果已保存并重新打开核对。":"已保存的对比记录。当前工程需要重新核对。";
  var assumptions=new List<string>();
  foreach(var value in Array(comparison,"assumptions"))assumptions.Add(Convert.ToString(value));
  Control<TextBlock>("RevisionAssumptions").Text=String.Join("\n",assumptions);
  tab.Visibility=Visibility.Visible;tabs.SelectedItem=tab;
 }
 void LoadImage(string control,string path) {
  if(!File.Exists(path))return;
  using(var stream=File.OpenRead(path)) { var bitmap=new BitmapImage();bitmap.BeginInit();bitmap.CacheOption=BitmapCacheOption.OnLoad;bitmap.StreamSource=stream;bitmap.EndInit();bitmap.Freeze();Control<Image>(control).Source=bitmap; }
 }
 void ShowSettings() {
  Window dialog;using(var stream=File.OpenRead(Path.Combine(root,"ui","SettingsWindow.xaml")))dialog=(Window)XamlReader.Load(stream);dialog.Owner=window;
  var provider=(ComboBox)dialog.FindName("ProviderBox");var address=(TextBox)dialog.FindName("BaseUrlBox");var model=(TextBox)dialog.FindName("ModelBox");
  var key=(PasswordBox)dialog.FindName("ApiKeyBox");var remember=(CheckBox)dialog.FindName("RememberBox");
  var eda=(TextBox)dialog.FindName("EdaPathBox");var workspace=(TextBox)dialog.FindName("WorkspaceBox");var message=(TextBlock)dialog.FindName("SettingsMessage");
  var suggestedEda=(DockPanel)dialog.FindName("EdaSuggestionPanel");
  suggestedEda.Visibility=String.IsNullOrEmpty(edaSuggestion)?Visibility.Collapsed:Visibility.Visible;
  ((TextBlock)dialog.FindName("EdaSuggestionPath")).Text=edaSuggestion;
  ((Button)dialog.FindName("UseDetectedEdaButton")).Click+=(s,e)=>eda.Text=edaSuggestion;
  var showEda=(CheckBox)dialog.FindName("ShowEdaBox");showEda.IsChecked=settings.ShowEdaWindows;
  provider.SelectedIndex=settings.Provider=="DeepSeek"?0:1;address.Text=settings.BaseUrl;model.Text=settings.Model;key.Password=sessionKey;remember.IsChecked=settings.RememberKey;
  eda.Text=settings.EdaCli;workspace.Text=settings.Workspace;address.IsReadOnly=provider.SelectedIndex==0;model.IsReadOnly=provider.SelectedIndex==0;
  string oldAddress=address.Text;
  provider.SelectionChanged+=(s,e)=> { key.Password="";remember.IsChecked=false;address.IsReadOnly=provider.SelectedIndex==0;model.IsReadOnly=provider.SelectedIndex==0;
   if(provider.SelectedIndex==0){address.Text="https://api.deepseek.com";model.Text="deepseek-flash";} };
  address.TextChanged+=(s,e)=> { if(address.Text!=oldAddress){key.Password="";remember.IsChecked=false;oldAddress=address.Text;} };
  bool inherited=!String.IsNullOrEmpty(Environment.GetEnvironmentVariable(settings.Provider=="DeepSeek"?"DEEPSEEK_API_KEY":"EDA_AGENT_API_KEY"));
  ((TextBlock)dialog.FindName("CredentialHint")).Text=inherited?"已检测到环境变量凭据；留空可沿用匹配服务的凭据。":"不保存时，密钥只在本次应用会话中使用。";
  ((Button)dialog.FindName("BrowseEdaButton")).Click+=(s,e)=> { var file=new Microsoft.Win32.OpenFileDialog{Title="选择嘉立创 EDA 客户端",Filter="嘉立创客户端|lceda-pro.exe|程序|*.exe"};if(file.ShowDialog(dialog)==true)eda.Text=file.FileName; };
  ((Button)dialog.FindName("BrowseWorkspaceButton")).Click+=(s,e)=> { using(var folder=new Forms.FolderBrowserDialog{Description="选择设计保存位置",SelectedPath=workspace.Text})if(folder.ShowDialog()==Forms.DialogResult.OK)workspace.Text=folder.SelectedPath; };
  ((Button)dialog.FindName("SettingsCancelButton")).Click+=(s,e)=>dialog.Close();
  ((Button)dialog.FindName("SaveSettingsButton")).Click+=(s,e)=> {
   try {
    Uri uri;if(!Uri.TryCreate(address.Text.Trim(),UriKind.Absolute,out uri)||uri.Scheme!="https"||!String.IsNullOrEmpty(uri.UserInfo)||!String.IsNullOrEmpty(uri.Query)||!String.IsNullOrEmpty(uri.Fragment))throw new Exception("API 地址应为 HTTPS 地址，不含认证信息或查询参数。");
    if(String.IsNullOrWhiteSpace(model.Text))throw new Exception("请填写模型名称。");
    sessionKey=key.Password;settings.Provider=provider.SelectedIndex==0?"DeepSeek":"Compatible";settings.BaseUrl=address.Text.Trim();settings.Model=model.Text.Trim();
    settings.EdaCli=eda.Text.Trim();settings.Workspace=Path.GetFullPath(workspace.Text);settings.RememberKey=remember.IsChecked==true;
    settings.ShowEdaWindows=showEda.IsChecked==true;
    settings.EncryptedKey=settings.RememberKey&&!String.IsNullOrEmpty(sessionKey)?Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(sessionKey),null,DataProtectionScope.CurrentUser)):"";
    Directory.CreateDirectory(profile);File.WriteAllText(settingsFile,json.Serialize(settings),new UTF8Encoding(false));dialog.Close();ClearPlan();Start(new Dictionary<string,object>{{"operation","check"}});
   }catch(Exception error){message.Text=error.Message;}
  };
  dialog.ShowDialog();
 }
}
