const titlePrefix = '[DEMO] ';
const sellerEmail = index => 'demo-seller-' + index + '@euromarket-demo.invalid';
const sellerEmails = Array.from({ length: 8 }, (_, index) => sellerEmail(index + 1));

module.exports = { titlePrefix, sellerEmails };
