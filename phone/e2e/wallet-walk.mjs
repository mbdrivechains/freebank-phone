// wallet-walk.mjs: walk the phone wallet (phase 1) in headless Chromium at phone size, with a simulated passkey that
// has PRF, against a running fbphoned. Serves dist-wallet/ on localhost (a secure context, and a domain WebAuthn accepts).
//   npx vite build -c vite.wallet.config.ts && node e2e/wallet-walk.mjs <shots dir> [make|restore <wordsfile>|send <wordsfile> <to> <sECX>|refuse|noprf]
//   refuse: make a wallet, then lose its passkey and ask for the words twice. noprf: a phone whose passkeys have no PRF.
// WALK_URL=https://… walks a live page instead of dist-wallet/ (WALK_RESOLVE=<ip> pins its name, for a resolver that
// still caches it as missing). Test words only.
import http from 'node:http';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
const { chromium, devices } = await import('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'dist-wallet');
const [shots, mode = 'make', ...args] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
  const f = join(root, p || 'index.html');
  if (!f.startsWith(root) || !existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': types[extname(f)] ?? 'application/octet-stream',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https: http://172.17.0.3:28490 http://127.0.0.1:28491; manifest-src 'self'; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = process.env.WALK_URL ?? `http://localhost:${server.address().port}/`; // WebAuthn takes a domain, not an IP

const pin = process.env.WALK_RESOLVE ? [`--host-resolver-rules=MAP ${new URL(base).hostname} ${process.env.WALK_RESOLVE}`] : [];
const browser = await chromium.launch({ args: pin });
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
  options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: mode !== 'noprf' },
});
const passkeys = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length;
let n = 0;
const shot = async (name) => page.screenshot({ path: join(shots, `${String(++n).padStart(2, '0')}-${name}.png`), fullPage: true });
const say = (s) => console.log(s);

try {
  await page.goto(base);
  await page.getByRole('button', { name: 'Make my wallet' }).waitFor();
  await shot('first');
  if (mode === 'noprf') {
    await page.getByRole('button', { name: 'Make my wallet' }).click();
    await page.locator('p.error').first().waitFor({ timeout: 30_000 });
    say(`no PRF: ${await page.locator('p.error').first().textContent()}`);
    say(`make greyed: ${await page.getByRole('button', { name: 'Make my wallet' }).isDisabled()}, words greyed: ${await page.getByRole('button', { name: 'I have my words' }).isDisabled()}`);
    await page.waitForTimeout(1000);
    say(`passkeys left on the phone: ${await passkeys()}`);
    await shot('noprf');
  } else if (mode === 'refuse') {
    await page.getByRole('button', { name: 'Make my wallet' }).click();
    await page.getByRole('heading', { name: 'Choose a server' }).waitFor({ timeout: 30_000 });
    await page.locator('button.server').first().click();
    await page.getByTestId('balance').waitFor({ timeout: 60_000 });
    const note = page.locator('p.card.warn');
    if (await note.count()) say(`faucet: ${await note.first().textContent()}`);
    await shot('home');
    await cdp.send('WebAuthn.clearCredentials', { authenticatorId }); // the browser lost the passkey
    await page.getByRole('button', { name: 'Settings' }).click();
    for (const n of [1, 2]) {
      await page.getByRole('button', { name: 'Show my twelve words' }).click();
      await page.locator('p.error').first().waitFor({ timeout: 60_000 });
      say(`refusal ${n}: ${await page.locator('p.error').first().textContent()}`);
    }
    await shot('refused');
    await page.getByRole('button', { name: 'Back' }).click();
    say(`error after leaving Settings: ${(await page.locator('p.error').count()) ? await page.locator('p.error').first().textContent() : 'none'}`);
  } else if (mode === 'make') {
    await page.getByRole('button', { name: 'Make my wallet' }).click();
    await page.getByRole('heading', { name: 'Choose a server' }).waitFor({ timeout: 30_000 });
    await shot('server');
    await page.locator('button.server').first().click();
    await page.getByTestId('balance').waitFor({ timeout: 60_000 });
    await shot('home-new');
    say(`home: send enabled? ${await page.getByRole('button', { name: 'Send' }).isEnabled()}`);
    await page.getByRole('button', { name: 'Show my words' }).click();
    await page.getByTestId('words').waitFor();
    const words = (await page.locator('[data-testid=words] .mono').allTextContents()).map((s) => s.trim());
    say(`words shown: ${words.length}`);
    await page.getByRole('button', { name: "I've written them down" }).click();
    const labels = await page.locator('label[for^=w]').allTextContents();
    const inputs = page.getByTestId('check-word');
    for (let i = 0; i < labels.length; i++) await inputs.nth(i).fill(words[Number(labels[i].replace(/\D/g, '')) - 1]);
    await shot('check');
    await page.getByRole('button', { name: 'Check' }).click();
    await page.getByTestId('balance').waitFor();
    say(`after check: send enabled? ${await page.getByRole('button', { name: 'Send' }).isEnabled()}`);
    await shot('home-checked');
    await page.getByRole('button', { name: 'Receive' }).click();
    say(`receive address: ${await page.getByTestId('address').textContent()}`);
    await shot('receive');
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await shot('settings');
    await page.getByRole('button', { name: 'Show my twelve words' }).click();
    await page.getByRole('button', { name: 'Done' }).waitFor({ timeout: 30_000 });
    await shot('words-again');
    const again = (await page.locator('[data-testid=words] .mono').allTextContents()).map((s) => s.trim());
    say(`words again via Face ID match: ${again.join(' ') === words.join(' ')}`);
  } else if (mode === 'restore' || mode === 'send') {
    const words = readFileSync(args[0], 'utf8').trim();
    await page.getByRole('button', { name: 'I have my words' }).click();
    await page.getByTestId('restore-words').fill(words.split(' ').slice(0, 11).join(' ') + ' zoo');
    say(`one wrong word: ${await page.locator('p.error').first().textContent()}`);
    await page.getByTestId('restore-words').fill(words);
    await shot('restore');
    await page.getByRole('button', { name: 'Bring it back' }).click();
    await page.getByRole('heading', { name: 'Choose a server' }).waitFor({ timeout: 30_000 });
    await page.locator('button.server').first().click();
    await page.getByTestId('balance').waitFor({ timeout: 120_000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid=balance]')?.textContent?.includes('…'), null, { timeout: 60_000 });
    say(`restored balance: ${await page.getByTestId('balance').textContent()}`);
    await shot('home-restored');
    if (mode === 'send') {
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByTestId('send-to').fill(args[1]);
      await page.getByTestId('send-amount').fill(args[2]);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByTestId('review').waitFor({ timeout: 60_000 });
      say(`review: ${(await page.getByTestId('review').innerText()).replace(/\n/g, ' | ')}`);
      await shot('review');
      await page.getByRole('button', { name: 'Pay with Face ID' }).click();
      await page.getByRole('heading', { name: 'Sent' }).waitFor({ timeout: 60_000 });
      say(`sent: ${await page.locator('p.mono').textContent()}`);
      await shot('sent');
      await page.getByRole('button', { name: 'Done' }).click();
      await page.getByTestId('balance').waitFor();
      await page.waitForTimeout(2000);
      await shot('home-after-send');
    }
  }
} catch (e) {
  problems.push(`walk stopped: ${e.message.split('\n')[0]}`);
  await shot('stopped');
  const err = await page.locator('p.error').allTextContents();
  if (err.length) problems.push(`on screen: ${err.join(' / ')}`);
} finally {
  console.log(problems.length ? `PROBLEMS:\n  ${problems.join('\n  ')}` : 'no page errors');
  await browser.close();
  server.close();
}
