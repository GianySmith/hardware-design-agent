// Export the schematic itself, independently of the editor viewport.
export const exportSchematicPreviewCode = `
  const file=await eda.sch_ManufactureData.getPngFile('schematic',{width:1600});
  if(!file)throw Error('原理图 PNG 导出失败');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(![137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value))
    throw Error('原理图导出未返回单页 PNG');
  const chunks=[];
  for(let offset=0;offset<bytes.length;offset+=8192)
    chunks.push(String.fromCharCode(...bytes.subarray(offset,offset+8192)));
  return btoa(chunks.join(''));
`;
