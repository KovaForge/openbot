const { X509Certificate } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parse } = require("yaml");
const { checkSigningCertificate } = require("./scripts/kovaforge-certificate.cjs");

const base = parse(readFileSync(join(__dirname, "electron-builder.yml"), "utf8"));
const certificatePath = process.env.KOVAFORGE_PUBLIC_CERT;
if (!certificatePath) throw new Error("Set KOVAFORGE_PUBLIC_CERT to the public Windows signing certificate.");
const cert = new X509Certificate(readFileSync(certificatePath));
const publisherName = "KovaForge";
checkSigningCertificate(cert);
const productName = "OpenBot KovaForge";
module.exports = {
  ...base,
  appId: "com.kovaforge.openbot",
  productName,
  extraMetadata: {
    name: "openbot-kovaforge",
    productName,
    kovaForgeSignerSha256: cert.fingerprint256.replaceAll(":", ""),
  },
  protocols: [],
  artifactName: `OpenBot-KovaForge-\${version}-\${arch}.\${ext}`,
  publish: { provider: "github", owner: "KovaForge", repo: "openbot" },
  forceCodeSigning: true,
  beforePack(context) {
    if (context.electronPlatformName !== "win32") throw new Error("This configuration is Windows only.");
  },
  win: {
    ...base.win,
    verifyUpdateCodeSignature: true,
    signtoolOptions: {
      certificateSha1: cert.fingerprint.replaceAll(":", ""),
      signingHashAlgorithms: ["sha256"],
      publisherName: [publisherName],
    },
  },
  nsis: {
    ...base.nsis,
    include: "build/installer.kovaforge.nsh",
    perMachine: false,
    allowElevation: false,
    packElevateHelper: false,
    deleteAppDataOnUninstall: false,
    shortcutName: productName,
    uninstallDisplayName: productName,
    allowToChangeInstallationDirectory: false,
  },
};
