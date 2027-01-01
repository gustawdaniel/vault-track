// Set minimum widths so long amounts remain fully readable.
export function ledgerColumns(head:HTMLTableSectionElement){
  const key='vt-column-widths';
  const cells=Array.from(head.rows[0]!.cells);
  let widths:number[]=[];
  try {
    const saved=JSON.parse(localStorage.getItem(key)||'[]');
    if(Array.isArray(saved))widths=saved;
  }catch{}
  const persist=()=>{try{localStorage.setItem(key,JSON.stringify(widths))}catch{}};
  cells.forEach((cell,i)=>{
    const handle=document.createElement('button');
    handle.type='button';
    handle.className='column-grip';
    handle.title='Przeciągnij lub użyj strzałek. Podwójne kliknięcie przywraca szerokość.';
    handle.setAttribute('aria-label','Szerokość kolumny '+cell.innerText.trim());
    const apply=(width:number)=>{
      widths[i]=width?Math.max(80,Math.min(800,width)):0;
      cell.style.minWidth=widths[i]?widths[i]+'px':'';
      cell.style.width=cell.style.minWidth;
    };
    if(Number.isFinite(widths[i]))apply(widths[i]!);
    handle.onpointerdown=e=>{
      handle.setPointerCapture(e.pointerId);
      const start=cell.offsetWidth;
      handle.onpointermove=move=>apply(start+move.clientX-e.clientX);
    };
    handle.onlostpointercapture=()=>{handle.onpointermove=null;persist()};
    handle.ondblclick=()=>{apply(0);persist()};
    handle.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home'].includes(e.key))return;
      e.preventDefault();
      apply(e.key==='Home'?0:cell.offsetWidth+(e.key==='ArrowRight'?16:-16));
      persist();
    };
    cell.append(handle);
  });
}
