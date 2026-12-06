export function deviceQuery(lcsc: string) {
  if (!/^C[0-9]+$/.test(lcsc)) throw Error('无效立创 C 编号');
  return `await (async()=>{
    const libraryUuid=await eda.lib_LibrariesList.getSystemLibraryUuid();
    const candidates=await eda.lib_Device.searchByProperties(
      {supplierId:${JSON.stringify(lcsc)}},libraryUuid,undefined,undefined,20,1);
    const exact=candidates.filter(part=>part.otherProperty?.['Supplier Part']===${JSON.stringify(lcsc)} &&
      part.otherProperty?.Supplier==='LCSC' && part.otherProperty?.['Manufacturer Part']);
    if(exact.length!==1)throw Error('精确商品器件存在歧义或缺少完整采购属性 '+${JSON.stringify(lcsc)});
    const detail=await eda.lib_Device.get(exact[0].uuid,libraryUuid);
    const device={...exact[0],...detail,
      otherProperty:detail?.property?.otherProperty,
      symbolUuid:detail?.association?.symbolUuid,
      footprintUuid:detail?.association?.footprintUuid};
    if(device?.otherProperty?.['Supplier Part']!==${JSON.stringify(lcsc)} ||
      device.otherProperty.Supplier!=='LCSC' || !device.otherProperty['Manufacturer Part'])
      throw Error('器件详细数据与精确商品查询不一致');
    return {libraryUuid,device};
  })()`;
}
