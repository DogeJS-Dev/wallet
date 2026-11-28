import type { View } from '../app.js';
import { homeView, txView, unlockView } from './main.js';
import { lockView } from './lock.js';
import { backupView, endpointView, passphraseView, pinView, quizView, restoreView, seedView, watchView, welcomeView } from './onboarding.js';
import { receiveView } from './receive.js';
import { sendView } from './send.js';
import { aboutView, mainnetView, settingsView, wipeView, xpubView } from './settings.js';
import { signView } from './sign.js';
import { signinView } from './signin.js';
import { payreqView } from './payreq.js';
import { txFileView } from './txfile.js';
import { verifyView } from './verify.js';
import { hardwareView, ledgerCheckView } from './hardware.js';
import { payManyView } from './paymany.js';

export type Screen =
  | 'welcome'
  | 'seed'
  | 'quiz'
  | 'restore'
  | 'passphrase'
  | 'pin'
  | 'lock'
  | 'endpoint'
  | 'watch'
  | 'unlock'
  | 'home'
  | 'tx'
  | 'receive'
  | 'send'
  | 'sign'
  | 'txfile'
  | 'settings'
  | 'mainnet'
  | 'xpub'
  | 'wipe'
  | 'about'
  | 'verify'
  | 'signin'
  | 'backup'
  | 'payreq'
  | 'hardware'
  | 'ledgercheck'
  | 'paymany';

export const VIEWS: Record<Screen, View> = {
  welcome: welcomeView,
  seed: seedView,
  quiz: quizView,
  restore: restoreView,
  passphrase: passphraseView,
  pin: pinView,
  lock: lockView,
  endpoint: endpointView,
  watch: watchView,
  unlock: unlockView,
  home: homeView,
  tx: txView,
  receive: receiveView,
  send: sendView,
  sign: signView,
  txfile: txFileView,
  settings: settingsView,
  mainnet: mainnetView,
  xpub: xpubView,
  wipe: wipeView,
  about: aboutView,
  verify: verifyView,
  signin: signinView,
  backup: backupView,
  payreq: payreqView,
  hardware: hardwareView,
  ledgercheck: ledgerCheckView,
  paymany: payManyView,
};
