<script lang="ts">
  import {formatMoney} from '../lib/engine';
  import type {Currency} from '../lib/types';
  let {values,currency,delta}:{values:number[];currency:Currency;delta:number}=$props();
  const low=$derived(Math.min(...values));
  const span=$derived(Math.max(...values)-low);
  const points=$derived(values.map((v,i)=>[i*9,span?39-34*(v-low)/span:22]));
  const path=$derived(points.map(p=>p.join(',')).join(' '));
</script>
<div class="trend" style:color={delta<0?'var(--expense)':delta>0?'var(--income)':'var(--text-secondary)'} title="Saldo na koniec dnia według bieżących kursów. Bez przyszłych operacji.">
  <svg viewBox="0 0 276 44" role="img" aria-label="Wartość netto przez ostatnie 30 dni przy bieżących kursach">
    <defs><linearGradient id="worthFill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".2"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <polygon points={'0,44 '+path+' 270,44'} fill="url(#worthFill)"/>
    <polyline points={path} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="270" cy={points[30][1]} r="3" fill="currentColor"/>
  </svg>
  <div class="flex items-center justify-between gap-2"><span>30 dni · bieżące kursy</span><strong class="mono">{formatMoney(delta,currency,true)}</strong></div>
</div>
<style>
  .trend{font-size:11px;margin:6px 0}
  svg{display:block;width:100%;margin-bottom:3px}
  span{color:var(--text-secondary)}
</style>
