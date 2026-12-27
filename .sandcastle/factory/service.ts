import path from "node:path";
import type { Platform } from "./labels.ts";

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The user's own PATH, without the entries `npm run` puts in front of it. */
const servicePath = (value: string): string =>
  value
    .split(path.delimiter)
    .filter((dir) => !/node_modules|node-gyp-bin/u.test(dir))
    .join(path.delimiter);

interface Service {
  readonly repoDir: string;
  readonly home: string;
  readonly path: string;
}

const systemdUnit = (service: Service): string => `[Unit]
Description=Sandcastle software factory

[Service]
WorkingDirectory=${service.repoDir}
Environment="PATH=${service.path}"
Environment="FACTORY_HOME=${service.home}"
ExecStart=/usr/bin/env npm run factory
Restart=always
RestartSec=60

[Install]
WantedBy=default.target
`;

const launchdPlist = (service: Service): string => {
  const home = escapeXml(service.home);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>sandcastle.factory</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string><string>npm</string><string>run</string><string>factory</string>
  </array>
  <key>WorkingDirectory</key><string>${escapeXml(service.repoDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${escapeXml(service.path)}</string>
    <key>FACTORY_HOME</key><string>${home}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>${home}/factory.log</string>
  <key>StandardErrorPath</key><string>${home}/factory.log</string>
</dict>
</plist>
`;
};

/**
 * The service definition that keeps the factory running. It carries the PATH
 * of the shell that printed it, because a service's own PATH is too short to
 * find node, gh and claude.
 */
export const serviceFile = (
  options: Service & { readonly platform: Platform },
): string => {
  const service = { ...options, path: servicePath(options.path) };
  return options.platform === "linux"
    ? systemdUnit(service)
    : launchdPlist(service);
};
