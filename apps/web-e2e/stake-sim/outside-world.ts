/**
 * Stand-ins for everything outside the hub: an email inbox (SMTP), Twilio,
 * Facebook and the image service. Everything received is appended to
 * .run/outside.jsonl; nothing leaves this machine.
 *
 * Addresses and numbers can misbehave the way real ones do:
 *   bounce@…  -> refused for good      slow@… -> refused once, then accepted
 *   …0100     -> invalid number        …0199  -> Twilio unavailable once
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { OUTSIDE_PORT, SMTP_PORT, runDir } from './env';

mkdirSync(runDir, { recursive: true });
const logFile = path.join(runDir, 'outside.jsonl');
let count = 0;
const refusedOnce = new Set<string>();
/** Facebook tokens that have been revoked "at Facebook". */
const revokedTokens = new Set<string>();

function record(kind: string, data: Record<string, unknown>): string {
  count += 1;
  const id = `${kind}-${count}`;
  appendFileSync(
    logFile,
    `${JSON.stringify({ id, kind, at: new Date().toISOString(), ...data })}\n`,
  );
  return id;
}

function decodeQp(input: string): string {
  const bytes: number[] = [];
  const text = input.replace(/=\r?\n/g, '');
  for (let i = 0; i < text.length; i += 1) {
    const hex = text.slice(i + 1, i + 3);
    if (text[i] === '=' && /^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(...Buffer.from(text[i] ?? '', 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

function decodeHeader(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_m, enc: string, body: string) =>
      enc.toLowerCase() === 'b'
        ? Buffer.from(body, 'base64').toString('utf8')
        : decodeQp(body.replace(/_/g, ' ')),
    );
}

function parseMail(raw: string): Record<string, unknown> {
  const split = raw.search(/\r?\n\r?\n/);
  const headers: Record<string, string> = {};
  for (const line of raw
    .slice(0, split)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0)
      headers[line.slice(0, colon).toLowerCase()] = decodeHeader(line.slice(colon + 1).trim());
  }
  let body = raw.slice(split).replace(/^\r?\n\r?\n/, '');
  const encoding = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  if (encoding === 'quoted-printable') body = decodeQp(body);
  if (encoding === 'base64') body = Buffer.from(body, 'base64').toString('utf8');
  return { from: headers.from, subject: headers.subject, headers, body };
}

net
  .createServer((socket) => {
    let buffer = '';
    let data = false;
    let login = 0;
    let to: string[] = [];
    const say = (line: string): void => void socket.write(`${line}\r\n`);
    say('220 stand-in ready');
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const mail = parseMail(buffer.slice(0, end).replace(/\r\n\.\./g, '\r\n.'));
          buffer = buffer.slice(end + 5);
          data = false;
          for (const address of to) record('email', { to: address.toLowerCase(), ...mail });
          to = [];
          say('250 OK');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const cmd = line.toUpperCase();
        if (login > 0) {
          login -= 1;
          say(login > 0 ? '334 UGFzc3dvcmQ6' : '235 OK');
        } else if (cmd.startsWith('EHLO')) {
          socket.write('250-stand-in\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n');
        } else if (cmd.startsWith('AUTH PLAIN')) {
          if (cmd.trim() === 'AUTH PLAIN') {
            login = 1;
            say('334 ');
          } else say('235 OK');
        } else if (cmd.startsWith('AUTH LOGIN')) {
          login = 2;
          say('334 VXNlcm5hbWU6');
        } else if (cmd.startsWith('RCPT TO')) {
          const address = /<([^>]+)>/.exec(line)?.[1] ?? '';
          if (address.startsWith('bounce')) {
            record('email-refused', { to: address });
            say('550 5.1.1 No such mailbox');
          } else if (address.startsWith('slow') && !refusedOnce.has(address)) {
            refusedOnce.add(address);
            record('email-refused', { to: address });
            say('451 4.7.1 Try again later');
          } else {
            to.push(address);
            say('250 OK');
          }
        } else if (cmd === 'DATA') {
          data = true;
          say('354 Go ahead');
        } else if (cmd === 'QUIT') {
          say('221 Bye');
          socket.end();
        } else say('250 OK');
      }
    });
  })
  .listen(SMTP_PORT, '127.0.0.1');

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

http
  .createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url ?? '/', 'http://stand-in');
      const [, service = '', ...rest] = url.pathname.split('/');
      const route = rest.join('/');
      if (service === 'control') {
        if (route === 'revoke-facebook-token')
          revokedTokens.add(url.searchParams.get('token') ?? '');
        return json(res, 200, { ok: true });
      }
      if (service === 'api.twilio.com') {
        const form = new URLSearchParams(body);
        const to = form.get('To') ?? '';
        const digits = to.replace(/\D/g, '');
        if (digits.endsWith('0100')) {
          record('sms-refused', { to });
          return json(res, 400, {
            code: 21211,
            message: "The 'To' number is not a valid phone number.",
          });
        }
        if (digits.endsWith('0199') && !refusedOnce.has(to)) {
          refusedOnce.add(to);
          record('sms-refused', { to });
          return json(res, 503, { message: 'Service unavailable' });
        }
        return json(res, 201, {
          sid: record('sms', { to, from: form.get('From'), body: form.get('Body') }),
        });
      }
      if (service === 'graph.facebook.com') {
        if (route.endsWith('oauth/access_token'))
          return json(res, 200, { access_token: 'fictional-user-token' });
        if (route.endsWith('me/accounts')) {
          return json(res, 200, {
            data: [
              {
                id: '555000111',
                name: 'Fictional Cedar Ridge Stake',
                access_token: 'fictional-page-a',
              },
              { id: '555000222', name: 'Fictional Stake Youth', access_token: 'fictional-page-b' },
            ],
          });
        }
        const token = url.searchParams.get('access_token') ?? '';
        if (revokedTokens.has(token)) {
          record('facebook-refused', { route });
          return json(res, 401, {
            error: { message: 'Error validating access token.', code: 190 },
          });
        }
        return json(res, 200, {
          id: record('facebook', { route, post: JSON.parse(body || '{}') as unknown }),
        });
      }
      if (service === 'api.openai.com') {
        record('image', { body });
        return json(res, 200, {
          data: [{ url: 'https://images.example.test/fictional-generated.png' }],
        });
      }
      return json(res, 404, { error: 'No stand-in for this address.' });
    });
  })
  .listen(OUTSIDE_PORT, '127.0.0.1', () => console.log('Outside-world stand-ins ready.'));
