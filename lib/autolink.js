"use strict";

/**
 * @module lib/autolink
 *
 * Text of a post as HTML, with links. The content of a post is plain text. A
 * Fediverse server shows the HTML that it gets and does not look for addresses
 * in the text, so an address without `<a>` is not a link for its readers.
 */

/** An http(s) address, without the punctuation of the sentence after it. */
const ADDRESS = /(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/;

/**
 * Escapes a text and makes a link of each address.
 * @param {string} text Plain text.
 * @param {(value: string) => string} escape Escape function for text and attributes.
 * @returns {string} HTML.
 */
function autolink(text, escape) {
  return String(text)
    .split(ADDRESS)
    .map((part, index) => (index % 2 ? `<a href="${escape(part)}">${escape(part)}</a>` : escape(part)))
    .join("");
}

module.exports = { autolink };
