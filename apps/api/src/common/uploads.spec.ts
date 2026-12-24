import { IMAGE_EXTENSIONS, setUploadHeaders, uploadPath } from './uploads';

describe('uploads', () => {
  it('saves images only, each under an extension that is served as an image', () => {
    expect(Object.keys(IMAGE_EXTENSIONS).every((type) => type.startsWith('image/'))).toBe(true);
    expect(new Set(Object.values(IMAGE_EXTENSIONS))).toEqual(new Set(['.png', '.jpg', '.webp']));
    // An SVG can carry a script.
    expect(IMAGE_EXTENSIONS['image/svg+xml']).toBeUndefined();
    expect(IMAGE_EXTENSIONS['text/html']).toBeUndefined();
  });

  it('serves every file as its own type and never as a page', () => {
    const headers: Record<string, string> = {};
    setUploadHeaders({ setHeader: (name, value) => (headers[name] = value) });
    expect(headers).toEqual({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
  });

  it("doesn't leave the folder", () => {
    expect(uploadPath('/uploads/../.env')).toBeNull();
    expect(uploadPath('/uploads/a.jpg')).toMatch(/uploads\/a\.jpg$/);
  });
});
