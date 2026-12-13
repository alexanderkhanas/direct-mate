import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** A send that hasn't answered in this long has failed. */
const SEND_TIMEOUT_MS = 10_000;
const RESEND_API = 'https://api.resend.com/emails';

/**
 * Email from DirectMate (today only the password reset), through Resend's HTTP API: `MAIL_API_KEY`, from `MAIL_FROM`
 * (a sender on a domain verified at Resend). Without a key nothing is sent and a line is logged, so development needs
 * no account. Never throws: a send is reported as false.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    return !!this.config.get<string>('mail.apiKey');
  }

  async send(message: MailMessage): Promise<boolean> {
    const apiKey = this.config.get<string>('mail.apiKey');
    if (!apiKey) {
      this.logger.warn(`No MAIL_API_KEY: «${message.subject}» was not sent`);
      return false;
    }
    try {
      const res = await fetch(RESEND_API, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: this.config.get<string>('mail.from'),
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.error(`Email «${message.subject}» was refused: ${res.status} ${(await res.text()).slice(0, 300)}`);
        return false;
      }
      return true;
    } catch (err) {
      this.logger.error(`Email «${message.subject}» failed: ${(err as Error).message}`);
      return false;
    }
  }
}
