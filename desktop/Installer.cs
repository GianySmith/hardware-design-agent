using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;
using System.Drawing;
using System.Diagnostics;

public static class AgentInstaller {
 [STAThread] public static int Main(string[] args) {
  if(args.Length==2&&args[0]=="--extract") {
   try { Extract(args[1]);return 0; } catch(Exception error){Console.Error.WriteLine(error.Message);return 1;}
  }
  Application.EnableVisualStyles();
  var form=new Form { Text="安装硬件设计 Agent",Width=600,Height=340,StartPosition=FormStartPosition.CenterScreen,Font=new Font("Microsoft YaHei UI",10),FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false };
  var heading=new Label { Text="硬件设计 Agent · 开发预览版",Left=28,Top=25,Width=530,Height=32,Font=new Font("Microsoft YaHei UI",15,FontStyle.Bold) };
  var description=new Label { Text="包含运行环境，无需安装 Node 或 Codex。\n需要已安装嘉立创 EDA 专业版，并配置自己的模型 API。",Left=28,Top=70,Width=530,Height=48 };
  var path=new TextBox { Left=28,Top=137,Width=525,Text=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"HardwareDesignAgent","app-0.1.0-preview") };
  var note=new Label { Text="请使用新的空目录；现有设计和配置不会被覆盖。",Left=28,Top=173,Width=525,Height=25,ForeColor=Color.DimGray };
  var launch=new CheckBox { Text="安装后启动应用",Left=28,Top=207,Width=220,Checked=true };
  var install=new Button { Text="安装",Left=445,Top=235,Width=110,Height=36 };
  install.Click+=(s,e)=> {
   try {install.Enabled=false;Extract(path.Text);note.Text="安装完成。";
    if(launch.Checked)Process.Start(Path.Combine(Path.GetFullPath(path.Text),"HardwareDesignAgent.exe"));form.Close();
   } catch(Exception error){note.Text=error.Message;install.Enabled=true;}
  };
  form.Controls.AddRange(new Control[]{heading,description,path,note,launch,install});Application.Run(form);return 0;
 }
 static void Extract(string destination) {
  var target=Path.GetFullPath(destination).TrimEnd(Path.DirectorySeparatorChar);
  if(Directory.Exists(target)||File.Exists(target))throw new IOException("该目录已存在，请选择新的安装目录。");
  var prefix=target+Path.DirectorySeparatorChar;
  using(var payload=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) {
   if(payload==null)throw new IOException("安装包缺少文件。");
   using(var zip=new ZipArchive(payload,ZipArchiveMode.Read)) {
    foreach(var entry in zip.Entries) {
     var full=Path.GetFullPath(Path.Combine(target,entry.FullName));
     if(!full.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))throw new IOException("安装包包含无效路径。");
    }
    Directory.CreateDirectory(target);
    foreach(var entry in zip.Entries) {
     var full=Path.GetFullPath(Path.Combine(target,entry.FullName));
     if(String.IsNullOrEmpty(entry.Name)){Directory.CreateDirectory(full);continue;}
     Directory.CreateDirectory(Path.GetDirectoryName(full));entry.ExtractToFile(full,false);
    }
   }
  }
 }
}
