function checkSigningCertificate(cert) {
  const now = Date.now();
  const usages = cert.keyUsage;
  if (
    cert.subject !== "CN=KovaForge" ||
    cert.ca !== false ||
    usages?.length !== 1 ||
    usages[0] !== "1.3.6.1.5.5.7.3.3" ||
    !(now >= cert.validFromDate.getTime() && now < cert.validToDate.getTime())
  ) {
    throw new Error("Expected a current KovaForge end-entity certificate for code signing only.");
  }
}

module.exports = { checkSigningCertificate };
