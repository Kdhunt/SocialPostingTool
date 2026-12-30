import { describe, expect, it } from 'vitest';
import { chooseFacebookPageRequestSchema, connectFacebookPageRequestSchema } from './facebook-page.schema.js';

describe('connectFacebookPageRequestSchema', () => {
  it('refuses a Page name or web address in place of the Page number', () => {
    for (const pageId of ['', 'fictional-ward', 'https://facebook.example/fictional-ward']) {
      expect(connectFacebookPageRequestSchema.safeParse({ pageId, pageAccessToken: 'token' }).success).toBe(false);
      expect(chooseFacebookPageRequestSchema.safeParse({ pageId }).success).toBe(false);
    }
    expect(chooseFacebookPageRequestSchema.parse({ pageId: ' 555000333 ' }).pageId).toBe('555000333');
  });

  it('accepts a page id, token, and optional name', () => {
    const parsed = connectFacebookPageRequestSchema.parse({
      pageId: '111',
      pageAccessToken: 'EAABtest',
      pageName: 'Fictional Ward Page',
    });
    expect(parsed.pageId).toBe('111');
    expect(parsed.pageName).toBe('Fictional Ward Page');
  });

  it('rejects a missing token', () => {
    const result = connectFacebookPageRequestSchema.safeParse({ pageId: '111' });
    expect(result.success).toBe(false);
  });
});

describe('chooseFacebookPageRequestSchema', () => {
  it('requires a page id', () => {
    expect(chooseFacebookPageRequestSchema.parse({ pageId: '222' }).pageId).toBe('222');
    expect(chooseFacebookPageRequestSchema.safeParse({}).success).toBe(false);
  });
});
