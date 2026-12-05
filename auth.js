// Passwords are never stored as plain text: only a salted scrypt hash.
const crypto = require('node:crypto');

const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');

function checkPassword(password, salt, hash) {
  return crypto.timingSafeEqual(Buffer.from(hashPassword(password, salt), 'hex'), Buffer.from(hash, 'hex'));
}

module.exports = { hashPassword, checkPassword };
