import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jpegSize } from '../../src/ui/Help';

const url = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;

describe('jpegSize: the size of the guide images', () => {
  it('reads the size of each image in docs/img/', () => {
    const files = readdirSync('docs/img').filter((f) => f.endsWith('.jpg'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const s = jpegSize(url(readFileSync(`docs/img/${f}`)));
      expect(s, f).not.toBeNull();
      expect(s!.width, f).toBeGreaterThan(0);
      expect(s!.height, f).toBeGreaterThan(0);
    }
    // 2 known sizes (from the file headers).
    expect(jpegSize(url(readFileSync('docs/img/audit.jpg')))).toEqual({ width: 1200, height: 720 });
    expect(jpegSize(url(readFileSync('docs/img/upozorneni.jpg')))).toEqual({ width: 900, height: 560 });
  });

  it('gives null for data that is not a JPEG', () => {
    expect(jpegSize('data:image/png;base64,iVBORw0KGgo=')).toBeNull();
    expect(jpegSize('data:image/jpeg;base64,')).toBeNull();
    expect(jpegSize('data:image/jpeg;base64,@@@@')).toBeNull();
    expect(jpegSize('no data url')).toBeNull();
  });
});
