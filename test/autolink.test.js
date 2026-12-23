"use strict";

/**
 * What this file tests
 * --------------------
 * The links in the text of a post (lib/autolink.js): an address becomes a link,
 * the punctuation after it does not, and the text stays escaped.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { autolink } = require("../lib/autolink.js");
const { escapeHtml, renderPostPage } = require("../services/preview.js");

test("an address becomes a link without the punctuation after it", () => {
  assert.equal(
    autolink("Read https://example.org/a?b=1&c=2. Then (http://example.org) stop.", escapeHtml),
    'Read <a href="https://example.org/a?b=1&amp;c=2">https://example.org/a?b=1&amp;c=2</a>. Then (<a href="http://example.org">http://example.org</a>) stop.'
  );
});

test("a text without an address, and markup, are escaped", () => {
  assert.equal(autolink("a < b & c", escapeHtml), "a &lt; b &amp; c");
  assert.equal(
    autolink('https://example.org/"><script>x</script> javascript:alert(1)', escapeHtml),
    '<a href="https://example.org/">https://example.org/</a>&quot;&gt;&lt;script&gt;x&lt;/script&gt; javascript:alert(1)'
  );
});

test("the web page of a post has the link", () => {
  const post = { id: "x", actor: "ghostyles", content: "Try it: https://example.org/", createdAt: "2026-12-23T00:00:00.000Z" };
  assert.match(renderPostPage(post, { baseUrl: "https://example.org" }), /<p>Try it: <a href="https:\/\/example\.org\/">/);
});
