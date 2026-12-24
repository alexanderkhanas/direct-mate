import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * The public demo runs paid model calls for anyone, so it answers only where `DEMO_ENABLED=true`; elsewhere its routes
 * don't exist (404). Off by default: the widget is on no page.
 */
@Injectable()
export class DemoEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    if (this.config.get<boolean>('demo.enabled') !== true) throw new NotFoundException();
    return true;
  }
}
