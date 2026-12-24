import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

/** The controller saves under the working folder's `uploads`, read when it loads: a temporary one here. */
describe('training screenshots upload', () => {
  const cwd = process.cwd();
  const folder = mkdtempSync(join(tmpdir(), 'dm-uploads-'));
  let app: INestApplication;

  beforeAll(async () => {
    process.chdir(folder);
    mkdirSync('uploads');
    const { ScreenshotUploadController } = await import('./screenshot-upload.controller');
    const { ScreenshotImportJob } = await import('./entities/screenshot-import-job.entity');
    const { ScreenshotImportFile } = await import('./entities/screenshot-import-file.entity');
    const { ScreenshotExtractionService } = await import('./screenshot-extraction.service');
    const repo = { create: (row: object) => row, save: async (row: object) => (Array.isArray(row) ? row : { id: 'job1', ...row }) };
    const module = await Test.createTestingModule({
      controllers: [ScreenshotUploadController],
      providers: [
        { provide: getRepositoryToken(ScreenshotImportJob), useValue: repo },
        { provide: getRepositoryToken(ScreenshotImportFile), useValue: repo },
        { provide: ScreenshotExtractionService, useValue: { processJob: async () => undefined } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp(): { getRequest(): { user?: object } } }) => {
          ctx.switchToHttp().getRequest().user = { sub: 'u1', tenantId: 't1', role: 'owner' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.chdir(cwd);
    rmSync(folder, { recursive: true, force: true });
  });

  const saved = () => readdirSync(join(folder, 'uploads'));

  it('saves a page sent as a PNG under .png, whatever its own name says', async () => {
    await request(app.getHttpServer())
      .post('/training/screenshots/upload')
      .attach('files', Buffer.from('<script>alert(1)</script>'), { filename: 'chat.html', contentType: 'image/png' })
      .expect(201);
    expect(saved().map((name) => extname(name))).toEqual(['.png']);
  });

  it('refuses a file that is not an image', async () => {
    const before = saved().length;
    await request(app.getHttpServer())
      .post('/training/screenshots/upload')
      .attach('files', Buffer.from('<p>hi</p>'), { filename: 'chat.html', contentType: 'text/html' })
      .expect(400);
    expect(saved()).toHaveLength(before);
  });
});
