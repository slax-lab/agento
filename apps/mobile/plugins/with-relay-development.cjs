const { withAndroidManifest, withInfoPlist } = require('expo/config-plugins');

// The app only talks to the HTTPS/WSS relay. Cleartext and arbitrary loads stay
// disabled in every build; local networking is allowed for the Metro dev server.
module.exports = function withRelayNetworking(config) {
  config = withInfoPlist(config, value => {
    const { NSAllowsArbitraryLoads: _removed, ...transport } = value.modResults.NSAppTransportSecurity || {};
    value.modResults.NSAppTransportSecurity = { ...transport, NSAllowsLocalNetworking: true };
    delete value.modResults.NSLocalNetworkUsageDescription;
    return value;
  });
  return withAndroidManifest(config, value => {
    const application = value.modResults.manifest.application?.[0];
    if (application) application.$['android:usesCleartextTraffic'] = 'false';
    return value;
  });
};
