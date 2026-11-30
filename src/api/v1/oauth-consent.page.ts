import { ConsentPage } from '../../schemas/oauth.schema';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * The consent page shown after the sign-in: which client asks for access, where
 * it sends the user back, as whom. Plain HTML, no script: the form posts to
 * /oauth/consent with the state and the one-time anti-forgery token.
 */
export function consentPage(page: ConsentPage, title: string): string {
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Autorizza ${escape(page.client_name)} · ${escape(title)}</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f6f4; --card: #fff; --ink: #1d1f1e; --muted: #5d625f; --line: #dcdedb; --accent: #1f5f4a; }
  @media (prefers-color-scheme: dark) { :root { --bg: #151716; --card: #1f2221; --ink: #ecefed; --muted: #a3aaa6; --line: #343836; --accent: #7cc4a7; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
  main { width: min(440px, calc(100% - 32px)); background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 28px; box-sizing: border-box; }
  h1 { font-size: 1.25rem; margin: 0 0 12px; }
  p { margin: 0 0 12px; color: var(--muted); }
  strong { color: var(--ink); }
  .actions { display: flex; gap: 12px; margin-top: 20px; }
  button { flex: 1; font: inherit; padding: 10px 14px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--ink); cursor: pointer; }
  button[value="approve"] { background: var(--accent); border-color: var(--accent); color: var(--card); font-weight: 600; }
</style>
</head>
<body>
<main>
  <h1>${escape(page.client_name)} chiede di accedere a ${escape(title)}</h1>
  <p>Potrà usare gli strumenti di ${escape(title)} a nome tuo, con i tuoi permessi, finché non revochi l'accesso.</p>
  <p>Sei entrato come <strong>${escape(page.user_email)}</strong>. Dopo la conferma tornerai su <strong>${escape(page.redirect_host)}</strong>.</p>
  <p>Consenti solo se hai appena collegato tu questo client.</p>
  <form method="post" action="/oauth/consent">
    <input type="hidden" name="state" value="${escape(page.state)}">
    <input type="hidden" name="csrf" value="${escape(page.csrf)}">
    <div class="actions">
      <button type="submit" name="decision" value="deny">Rifiuta</button>
      <button type="submit" name="decision" value="approve">Consenti</button>
    </div>
  </form>
</main>
</body>
</html>`;
}
