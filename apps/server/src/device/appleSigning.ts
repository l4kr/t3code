export const appleSigningScript = String.raw`
const appleSigningEnvironment = env => {
  if (process.platform !== 'darwin' || env.AGENT_DEVICE_IOS_TEAM_ID) return {};
  const { X509Certificate } = require('node:crypto');
  const found = require('node:child_process').spawnSync('security', ['find-certificate', '-a', '-c', 'Apple Development', '-p'], { encoding: 'utf8', timeout: 10000 });
  const team = ((found.stdout || '').match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) || [])
    .map(pem => new X509Certificate(pem))
    .filter(certificate => Date.parse(certificate.validTo) > Date.now())
    .sort((a, b) => Date.parse(b.validTo) - Date.parse(a.validTo))
    .map(certificate => /^OU=([A-Z0-9]{10})$/m.exec(certificate.subject)?.[1])
    .find(Boolean);
  if (!team) return {};
  return { AGENT_DEVICE_IOS_TEAM_ID: team, AGENT_DEVICE_IOS_BUNDLE_ID: env.AGENT_DEVICE_IOS_BUNDLE_ID || 'codes.t3.agentdevice.' + team.toLowerCase() };
};
`;
