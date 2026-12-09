/**
 * Plugin konfiguracji Expo: zezwala na zwykłe HTTP (bez TLS) wyłącznie do serwerów OSRM w sieci
 * lokalnej (np. http://192.168.31.15:5001). Android w wersji release domyślnie blokuje HTTP, przez co
 * własny serwer tras dla Krakowa był dla aplikacji niewidoczny. Cały pozostały ruch nadal wymaga HTTPS.
 */
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('@expo/config-plugins');

// Adresy, pod którymi w trybie deweloperskim działa Metro (podgląd aplikacji z komputera)
const DEV_HOSTS = ['localhost', '127.0.0.1', '10.0.2.2'];

function buildNetworkSecurityConfig(hosts) {
  const domains = [...new Set([...hosts, ...DEV_HOSTS])]
    .map((host) => `    <domain includeSubdomains="false">${host}</domain>`)
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Wygenerowane przez plugins/withLocalOsrmCleartext.js -->
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
${domains}
  </domain-config>
</network-security-config>
`;
}

module.exports = function withLocalOsrmCleartext(config, { hosts = [] } = {}) {
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'network_security_config.xml'), buildNetworkSecurityConfig(hosts));
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return cfg;
  });
};

module.exports.buildNetworkSecurityConfig = buildNetworkSecurityConfig;
