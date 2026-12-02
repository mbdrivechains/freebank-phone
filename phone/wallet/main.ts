// The phone wallet's page (phase 1, easynet only), built on its own (vite.wallet.config.ts) for its own hostname,
// with nothing else served there (security's review 2.1).
import '../src/app.css';
import Wallet from '../src/wallet/Wallet.svelte';
import { readInvite, takeInvite, type Invite, type Listed } from '../src/lib/wallet/flow';

declare const __WALLET_SERVERS__: Listed[];
declare const __WALLET_FAUCET__: string;
declare const __WALLET_COMMIT__: string;

// Take an invite out of the address bar before anything else runs.
const raw = takeInvite();
let invite: Invite | null = null;
let inviteError = '';
if (raw) {
  try {
    invite = readInvite(raw);
  } catch (e) {
    inviteError = (e as Error).message;
  }
}

export default new Wallet({
  target: document.getElementById('app')!,
  props: { invite, inviteError, listed: __WALLET_SERVERS__, faucet: __WALLET_FAUCET__, commit: __WALLET_COMMIT__ },
});
