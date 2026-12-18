import { sanitizeFormatHtml } from './management-fields';

describe('sanitizeFormatHtml', () => {
  it('keeps formatting tags and safe styles', () => {
    const out = sanitizeFormatHtml('<p style="text-align:center;color:#ff0000"><b>Hi</b> <u>there</u></p>');
    expect(out).toBe('<p style="text-align:center;color:#ff0000"><b>Hi</b> <u>there</u></p>');
  });
  it('removes scripts, event handlers, links and unsafe styles', () => {
    const out = sanitizeFormatHtml('<script>alert(1)</script><p onclick="x()" style="background:url(javascript:1);color:red">a<img src=x onerror=y><a href="javascript:1">l</a></p>');
    expect(out).toBe('<p style="color:red">al</p>');
  });
});
