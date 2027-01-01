<script lang="ts">
  let dialog: HTMLDialogElement;
  export function show() { dialog.showModal(); }
  const shortcuts = [
    ['Ctrl / ⌘ + K', 'Polecenia, konta i zapisane zapytania'],
    ['T', 'Nowy transfer'],
    ['C / D', 'Zmień kategorię / duplikuj wskazaną operację'],
    ['Ctrl / ⌘ + Z', 'Cofnij ostatnią szybką zmianę kategorii'],
    ['1 · 2 · 3 · 4', 'Księga · Analityka · Kategorie · Sync'],
    ['5', 'Rachunki'],
    ['/', 'Szukaj w księdze, kategoriach lub rachunkach'],
    ['N', 'Nowa transakcja'],
    ['A', 'Nowy Assert w księdze'],
    ['J / K', 'Następny / poprzedni wiersz księgi'],
    ['Spacja', 'Zaznacz wydatek w księdze'],
    ['Shift + klik', 'Zaznacz zakres wydatków'],
    ['Ctrl / ⌘ + klik', 'Przełącz zaznaczenie wydatku'],
    ['Enter', 'Edytuj wskazany wiersz lub zapisz kategorię w edytowanym polu'],
    ['Esc', 'Wyjdź z pola wyszukiwania lub zamknij okno'],
    ['?', 'Pokaż skróty'],
  ];
</script>

<dialog bind:this={dialog} aria-label="Skróty klawiaturowe" onkeydown={(e) => { if (e.key === "Escape") { e.preventDefault(); dialog.close(); } }}>
  <div class="flex items-center justify-between mb-3">
    <h2 class="text-lg">Skróty klawiaturowe</h2>
    <button aria-label="Zamknij" class="px-2 text-lg" onclick={() => dialog.close()}>×</button>
  </div>
  {#each shortcuts as [key, description]}
    <div class="line flex items-center justify-between gap-5 py-2">
      <span>{description}</span><kbd class="mono whitespace-nowrap">{key}</kbd>
    </div>
  {/each}
</dialog>

<style>
  dialog { margin:auto; padding:20px; width:min(440px,94vw); border-radius:9px; border:1px solid var(--border-subtle); background:var(--bg-surface); color:var(--text-primary); }
  dialog::backdrop { background:var(--backdrop-bg); }
  .line { border-top:1px solid var(--border-subtle); }
  kbd { color:var(--accent-primary); background:var(--accent-primary-bg); padding:3px 6px; border-radius:4px; }
</style>
