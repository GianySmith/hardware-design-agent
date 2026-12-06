import { deviceQuery } from './device-query.ts';
import type { LibraryTools, PartInfo } from './generation-planner.ts';

export function libraryTools(invoke: (code: string) => unknown, log: (text: string) => void = console.log): LibraryTools {
  return {
    async lookup(lcsc) {
      log('查询真实器件 ' + lcsc);
      return invoke(`
        const {libraryUuid:lib,device:part}=${deviceQuery(lcsc)};
        const geometry=await eda.lib_Symbol.getGeometry(part.symbolUuid||part.symbol?.uuid,lib);
        return {lcsc:${JSON.stringify(lcsc)},name:part.name,properties:part.otherProperty,
          footprint:part.footprint,pins:geometry?.pins??[]};
      `) as PartInfo;
    },
    async search(keyword) {
      log('搜索候选器件 ' + keyword);
      return invoke(`
        const results=await eda.lib_Device.search(${JSON.stringify(keyword)},undefined,undefined,undefined,5,1);
        return results.map(part=>({name:part.name,description:part.description,lcsc:part.otherProperty?.['Supplier Part']}));
      `);
    },
  };
}
