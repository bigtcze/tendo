import { createServer, type Server, type Socket } from 'node:net';
import { expect } from '@playwright/test';

/** One delivered message: its envelope recipients and its decoded plain-text and HTML parts. */
export type Mail = { to: string[]; text: string; html: string };

function decodeQuotedPrintable(body: string): string {
  const bytes = body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function part(raw: string, mediaType: string): string {
  const boundary = raw.match(/boundary="?([^"\r\n;]+)"?/)?.[1];
  const found = boundary && raw.split(`--${boundary}`).find((section) => section.includes(`Content-Type: ${mediaType}`));
  if (!found) throw new Error(`the message has no ${mediaType} part`);
  return decodeQuotedPrintable(found.slice(found.indexOf('\r\n\r\n') + 4));
}

/**
 * A minimal local SMTP server for one spec. It accepts every message, relays nothing and keeps messages in memory only.
 * The app reaches it through TENDO_SMTP_PORT, a loopback port the runner reserved.
 */
export class SmtpSink {
  private readonly mails: Mail[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly server: Server = createServer((socket) => this.serve(socket));

  async start(port: number) {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', resolve);
    });
  }

  async stop() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => { this.server.close(() => resolve()); });
  }

  /** The recipients of every message so far, in order. */
  recipients(): string[] {
    return this.mails.flatMap((mail) => mail.to);
  }

  /** Waits until exactly `count` messages have arrived and returns the last one. */
  async waitForMail(count: number): Promise<Mail> {
    await expect.poll(() => this.mails.length, { message: `${count} delivered messages` }).toBe(count);
    return this.mails[count - 1];
  }

  private serve(socket: Socket) {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('latin1');
    let buffer = '';
    let to: string[] = [];
    let inData = false;
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply('220 localhost ESMTP');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const terminator = inData ? '\r\n.\r\n' : '\r\n';
        const end = buffer.indexOf(terminator);
        if (end < 0) return;
        const content = buffer.slice(0, end);
        buffer = buffer.slice(end + terminator.length);
        if (inData) {
          const raw = content.replace(/\r\n\.\./g, '\r\n.');
          this.mails.push({ to, text: part(raw, 'text/plain'), html: part(raw, 'text/html') });
          to = [];
          inData = false;
          reply('250 accepted');
        } else if (/^DATA$/i.test(content)) {
          inData = true;
          reply('354 go ahead');
        } else if (/^QUIT$/i.test(content)) {
          reply('221 bye');
          socket.end();
        } else {
          const recipient = content.match(/^RCPT TO:<([^>]+)>/i)?.[1];
          if (recipient) to.push(recipient);
          reply('250 ok');
        }
      }
    });
  }
}
