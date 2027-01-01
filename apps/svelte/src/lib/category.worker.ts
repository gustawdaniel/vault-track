import {personalModel,type ModelHint} from './category-model';
import type {Transaction} from './types';
import {isUncategorizedCategory} from './engine';

let model:ReturnType<typeof personalModel>|undefined;
self.onmessage=({data})=>{
  if(data.kind==='train'){
    const rows:Transaction[]=data.rows;
    model=personalModel(rows,data.categories);
    const hints:[string,ModelHint][]=[];
    for(const t of rows){
      if(t.splitId||t.transferHash||!isUncategorizedCategory(t.category?.split('/')[0]))continue;
      const hint=model.predict(t);
      if(hint)hints.push([t.id,hint]);
    }
    self.postMessage({kind:'trained',hints,count:model.count});
  }else if(model){
    self.postMessage({kind:'prediction',request:data.request,hint:model.predict(data.tx)});
  }
};
