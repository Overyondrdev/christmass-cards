// Before every run: empty staging, recreate the test people and the sample clients, list open.
import { reset } from './helpers.mjs';

export default async function globalSetup() {
  console.log('staging reset:', await reset());
}
