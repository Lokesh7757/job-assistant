function validateMongoUri(uri) {
  const authority = /^mongodb(?:\+srv)?:\/\/([^/?#]+)/i.exec(uri)?.[1];
  if (!authority || /[<>]/.test(uri) || /(?:^|@|,)cluster0\.mongodb\.net(?=[:,]|$)/i.test(authority)) {
    const err = new Error('MONGODB_URI_INVALID: Set MONGODB_URI to a complete MongoDB connection string. Example placeholders are not valid.');
    err.dbPhase = 'configuration';
    throw err;
  }
}

module.exports = { validateMongoUri };
