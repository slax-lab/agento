const { withEntitlementsPlist, withFinalizedMod, withInfoPlist } = require('expo/config-plugins');
const plist = require('@expo/plist').default;
const fs = require('node:fs');
const path = require('node:path');

// Expo creates the WidgetKit target. This activity uses native ContentState
// instead of JS layouts in a shared container, so it needs no App Group.
module.exports = function withAgentActivity(config) {
  const target = 'ExpoWidgetsTarget';
  const group = 'group.' + config.ios.bundleIdentifier;
  const stripGroup = entitlements => {
    const key = 'com.apple.security.application-groups';
    if (!entitlements?.[key]) return;
    const rest = entitlements[key].filter(g => g !== group);
    if (rest.length) entitlements[key] = rest;
    else delete entitlements[key];
  };
  config = withEntitlementsPlist(config, mod => {
    stripGroup(mod.modResults);
    stripGroup(mod.ios.entitlements);
    return mod;
  });
  config = withInfoPlist(config, mod => {
    delete mod.modResults.ExpoWidgetsAppGroupIdentifier;
    return mod;
  });
  // Register the cleanup mods before Expo's mods so they run last.
  config = require('expo-widgets/app.plugin.js').default(config, { widgets: [] });
  const extension = config.extra.eas.build.experimental.ios.appExtensions.find(e => e.targetName === target);
  stripGroup(extension.entitlements);
  return withFinalizedMod(config, ['ios', mod => {
    const dir = path.join(mod.modRequest.platformProjectRoot, target);
    const file = path.join(dir, target + '.entitlements');
    const entitlements = plist.parse(fs.readFileSync(file, 'utf8'));
    stripGroup(entitlements);
    fs.writeFileSync(file, plist.build(entitlements));
    const swift = ['../modules/agento-transfer/ios/AgentStatus.swift', 'AgentActivity.swift']
      .map(source => fs.readFileSync(path.resolve(mod.modRequest.projectRoot, 'plugins', source), 'utf8')).join('\n');
    fs.writeFileSync(path.join(dir, 'index.swift'), swift);
    return mod;
  }]);
};
