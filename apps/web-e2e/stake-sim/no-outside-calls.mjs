/**
 * Loaded into the API, worker and web before anything else (--import).
 * Calls to the services the hub really uses are sent to the local stand-ins
 * in outside-world.ts. Any other connection off this machine is refused and
 * written to .run/blocked-calls.log, so nothing can reach a real person.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const OUTSIDE = 'http://127.0.0.1:3299';
const STOOD_IN = new Set([
  'api.twilio.com',
  'graph.facebook.com',
  'api.openai.com',
  'api.sendgrid.com',
  'api.resend.com',
]);
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);

function blocked(host) {
  const dir = process.env.SIM_RUN_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 'blocked-calls.log'), `${new Date().toISOString()} ${host}\n`);
  }
  return Object.assign(new Error(`The simulation blocked a call to ${host}.`), {
    code: 'ECONNREFUSED',
  });
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function simFetch(input, init) {
  const url = new URL(
    typeof input === 'string' || input instanceof URL ? String(input) : input.url,
  );
  if (STOOD_IN.has(url.hostname)) {
    return realFetch(`${OUTSIDE}/${url.hostname}${url.pathname}${url.search}`, init);
  }
  return realFetch(input, init);
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function simConnect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    typeof first === 'object' && first !== null ? first : { port: first, host: args[1] };
  const host = typeof options.host === 'string' ? options.host : '';
  if (!options.path && !LOCAL.has(host)) {
    const error = blocked(host);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return realConnect.apply(this, args);
};
