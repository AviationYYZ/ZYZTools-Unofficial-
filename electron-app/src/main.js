const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");
const crypto = require("crypto");
const childProcess = require("child_process");
const { sendPluginAction } = require("./plugin-actions");
const { sendAudioReplayCommand } = require("./audio-replay-ipc");
const updates = require("./github-updates");
const { publish: publishTest } = require("./test-publisher");
const publishingAuth = require('./publishing-auth');
const buildInfo = require("../package.json");
const { channel, destination, assertDestination } = require('./channel');
let publicationInProgress = false;
let checkedRelease = null;
const { app, BrowserWindow, dialog, ipcMain, shell, safeStorage, screen } = require("electron");
const aeroView=new (require('./aeroview-reader.cjs').AeroViewReader)(BrowserWindow);
const {writeWind:aeroViewWriteWind}=require('./aeroview-client');
app.setName(channel.name);
app.setPath('userData', path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), channel.userDataName));

let mainWindow = null;
let discordPresence = null;
let runtimeFolder, runtimeTimer, lastRuntimeNotice='';
const {RadarFeed,weatherSettings}=require('./radar-reflectivity');
const radarFeed=new RadarFeed();
const dllGuard=new (require('./euroscope-runtime').DllGuard)({version:app.getVersion(),otherChannelFolder:channel.test?'PreferredCYYZPdcPlugin':'ZYZTools-test'});
const runtimeState=()=>dllGuard.check(runtimeFolder||(runtimeFolder=installDestination(commandLinePluginFolder()||discoveredInstalledPluginFolder()||defaultParentFolder())));
const departureDesk = new (require('./departure-desk').DepartureDesk)({
  authorize: async folder => {
    appPolicy?.assert('operations');
    if (folder !== runtimeFolder || (await runtimeState()).blocked) throw Error('Check the installed EuroScope plugin.');
  },
  requestPdc: (folder, callsign, session) => sendPluginAction(folder, 'departure-desk-pdc', callsign, 5000, session),
});
app.on('before-quit', () => departureDesk.stop());
const recoveryChannels=new Set(['runtime:status','app:initialState','folder:browseParent','config:load','plugin:install','folder:open','appPolicy:state','updates:history','updates:openRelease','updates:preferences','updates:check','updates:download','updates:installStaged']);
function guarded(channelName,handler){
  ipcMain.handle(channelName,async(event,...args)=>{
    if(!recoveryChannels.has(channelName)){
      const safeStop=(channelName==='training:action'&&['pause','stop'].includes(args[0]))||
        (channelName==='training:multiplayer'&&['stop','hostStop','connectorStop','tunnelStop'].includes(args[0]))||
        (channelName==='training:instructor'&&args[0]==='disconnect');
      if(!safeStop&&(await runtimeState()).blocked)throw Error('Close EuroScope and install the matching ZYZTools plugin DLL before using this feature.');
    }
    return handler(event,...args);
  });
}
// EuroScope's classic direct connection uses fixed port 6809. Distinct loopback
// addresses keep production and test training sources separate without custom ports.
const localTraining=new (require('./local-training').LocalTraining)(channel.test?'127.0.0.1':'127.0.0.2',{liveWeather:process.env.ZYZTOOLS_CALM_WEATHER!=='1'});
const trainingMultiplayer=new (require('./training-multiplayer').TrainingMultiplayer)(localTraining,channel.test?6811:6812);
const trainingConnector=new (require('./training-fsd-tunnel').FsdConnector)(channel.test?'127.0.0.1':'127.0.0.2');
localTraining.enableRecording(path.join(app.getPath('userData'),'Sweatbox Replays'));
function markPlayback(){
 const marker=path.join(localTraining.replay.folder,'playback.active');
 try{
  if(localTraining.replay.tape)fs.writeFileSync(marker,String(Math.floor(Date.now()/1000)));
  else if(fs.existsSync(marker))fs.unlinkSync(marker);
 }catch{}
}
setInterval(markPlayback,5000).unref();
const tunnelCache=path.join(app.getPath('userData'),'managed-tunnel');
const hostCodes=require('./student-codes').hosting(()=>[trainingTunnel.status().url,trainingMultiplayer.server&&trainingMultiplayer.token]);
const trainingTunnel=new (require('./training-tunnel').TrainingTunnel)(tunnelCache,()=>trainingMultiplayer.server?trainingMultiplayer.status().url:null,{verify:()=>{
 const pinned=require('./training-tunnel-release.json'),source=app.isPackaged?path.join(process.resourcesPath,'tunnel/cloudflared.bin'):path.resolve(__dirname,'../../build/Tunnel/cloudflared.exe');
 if(!fs.existsSync(source))throw Error('Bundled tunnel helper missing. Reinstall this ZYZTools version.');const bytes=fs.readFileSync(source);if(crypto.createHash('sha256').update(bytes).digest('hex')!==pinned.sha256)throw Error('Bundled tunnel integrity check failed. Reinstall ZYZTools.');
 fs.mkdirSync(tunnelCache,{recursive:true});const target=path.join(tunnelCache,pinned.file);if(!fs.existsSync(target)||crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==pinned.sha256)fs.writeFileSync(target,bytes,{mode:0o700});return target;
}});
const sectorFile=()=>path.join(app.getPath('userData'),'training-sector.json');
async function readTrainingImport(file){return require('./training-import').readScenario(file,getTrainingSector(),async report=>{
 const detail=[...(report.rejected.length?['NOT IMPORTED:',...report.rejected]:[]),...report.warnings].join('\n');if(detail.length>12000)throw Error('Too many compatibility issues to review safely. Split or correct the scenario before importing.');
 const r=await dialog.showMessageBox(mainWindow,{type:'warning',title:'SweatBox compatibility review',message:report.imported+' of '+report.total+' aircraft can be imported.',detail,buttons:['Cancel','Import reviewed aircraft'],defaultId:0,cancelId:0,noLink:true});return r.response===1;
});}
let trainingSector=null;
function getTrainingSector(){if(!trainingSector){try{trainingSector=JSON.parse(fs.readFileSync(sectorFile(),'utf8'));}catch{trainingSector={fixes:[],lines:[]};}}return trainingSector;}
function prepareTraining(value){return require('./training-sector').resolveScenario(value,getTrainingSector());}
localTraining.planResolver=a=>require('./training-routes').expandRoute(a,getTrainingSector(),localTraining.runtimeWaypoints||localTraining.scenario.waypoints);
const instructorClient=new (require('./training-instructor').InstructorClient)(app.getPath('userData'),safeStorage);
const trainingCommandBridge=new (require('./training-command-bridge').TrainingCommandBridge)(path.join(app.getPath('userData'),'TrainingCommands'),channel.test?'test':'production',instructorClient,trainingConnector);
function ensureDiscordPresence(folder) {
  if (!discordPresence) {
    const { PresenceService } = require('./discord-presence');
    const file = path.join(app.getPath('userData'), 'discord-presence-settings.json');
    let selected = folder;
    if (!selected) {
      try { selected = JSON.parse(fs.readFileSync(file, 'utf8')).pluginFolder; } catch {}
    }
    selected = installDestination(selected || commandLinePluginFolder() || discoveredInstalledPluginFolder() || defaultParentFolder());
    discordPresence = new PresenceService(file, selected);
    discordPresence.start();
  }
  if (folder) discordPresence.folder = installDestination(folder);
  return discordPresence;
}
function fixWatchLaunch(args) {
  const fix=args.find(a=>/^--fixwatch=[A-Z0-9]{1,12}$/i.test(a))?.split("=")[1]?.toUpperCase();
  const index=args.indexOf("--plugin-dir"),folder=index>=0?args[index+1]:"";
  if(!fix||!folder||!path.isAbsolute(folder)||!fs.existsSync(path.join(folder,"PreferredCYYZPdcPlugin.dll")))return null;
  return {fix,folder};
}
let pendingFixWatch=fixWatchLaunch(process.argv),activeFixWatch=null;
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
else app.on('second-instance', (_event,args) => { pendingFixWatch=fixWatchLaunch(args)||pendingFixWatch; mainWindow?.show(); mainWindow?.focus(); });

const FILES_TO_INSTALL = [
  ...['CZYZConflictAlert.ini','aircraft_wake.csv','parallel_approaches.txt','speed_restrictions.csv','wake_separation.csv','caution_chime.wav','urgent_alert.wav'].map(name=>({name,preserve:true})),
  { name: "PreferredCYYZPdcPlugin.dll", preserve: false },
  { name: "PreferredCYYZPdcBridge.exe", preserve: false },
  { name: "PreferredCYYZAudioReplay.exe", preserve: false },
  { name: "EuroScopePlugInDll.dll", preserve: false },
  { name: "PDCBridge.ini", preserve: true },
  { name: "pdc_request.wav", preserve: false },
  { name: "cpdlc_rx.wav", preserve: false },
  { name: "IFR_release.wav", preserve: false },
  { name: "DEPARTURE_LIST_SETUP.md", preserve: false },
  { name: "CHANGELOG.md", preserve: false },
  { name: "README.md", preserve: false }
];

const pdcTemplates = require('./pdc-templates');
const DEFAULT_CONFIG = {
  pdc_template_bridge: pdcTemplates.defaults.bridge,
  pdc_template_hoppie: pdcTemplates.defaults.hoppie,
  schema_version: 1,
  hoppie_enabled: 0,
  hoppie_logon_code: "REPLACE_WITH_YOUR_HOPPIE_LOGON_CODE",
  station_code: "CYYZ",
  poll_seconds: 60,
  airport_direction: "EAST",
  operation: "DUALS",
  runway_assignment_config: "off",
  arrival_assignment_enabled: 0,
  arrival_assignment_flow: "west",
  ui_theme: "current",
  duals_mode: "off",
  confirm_every_pdc: 0,
  pdc_sound_enabled: 1,
  ifr_sound_enabled: 1,
  send_sound_enabled: 1,
  audio_replay_enabled: 1,
  audio_replay_seconds: 180,
  audio_replay_tx_radio_intensity: 70,
  audio_replay_capture_mode: "process",
  audio_replay_processes: "trackaudio.exe",
  audio_replay_folder: "Recordings",
  audio_replay_save_command: "replay save",
  trackaudio_version: "auto",
  test_mode: 0,
  debug_mode: 0,
  pdc_request_sound: "pdc_request.wav",
  ifr_release_sound: "IFR_release.wav",
  send_sound: "pdc_send.wav",
  settings_app_path: "",
  runway_assignments: {
    west: {
      "23": ["ANCOL", "ARROW", "AVSEP", "EBKIN", "PERLO", "GOPUP", "IKLEN", "KISEP", "LAKES", "MATES", "MIXUT", "NOSIK", "NUGOP", "PEMBA", "SEDOG", "TRNTO", "TULEK", "URSAL"],
      "24R": ["BETES", "BOMET", "DEDKI", "DUSOM", "KEPTA", "MAVAN", "OAKVL", "RIGUS", "TEVAD", "VERDO"]
    },
    east: {
      "05": ["ANCOL", "ARROW", "AVSEP", "EBKIN", "GOPUP", "IKLEN", "KISEP", "LAKES", "MATES", "NOSIK", "NUGOP", "PERLO", "SEDOG", "TRNTO", "TULEK", "URSAL"],
      "06L": ["BETES", "BOMET", "DEDKI", "DUSOM", "KEPTA", "MAVAN", "MIXUT", "OAKVL", "PEMBA", "RIGUS", "TEVAD", "VERDO"]
    }
  }
};

function roamingAppData() {
  return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
}

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
}

function defaultParentFolder() {
  return path.join(roamingAppData(), "EuroScope");
}

function commandLinePluginFolder() {
  const args = process.argv.slice(1);
  for (let i = 0; i < args.length; ++i) {
    const arg = String(args[i] || "");
    const lower = arg.toLowerCase();
    if (lower === "--plugin-dir" || lower === "--install-folder") {
      const next = args[i + 1];
      return next ? String(next).trim() : "";
    }
    if (lower.startsWith("--plugin-dir=")) {
      return arg.slice("--plugin-dir=".length).trim();
    }
    if (lower.startsWith("--install-folder=")) {
      return arg.slice("--install-folder=".length).trim();
    }
  }
  return "";
}

function localSettingsFolder() {
  return path.join(roamingAppData(), channel.localSettingsName);
}

function localSettingsPath() {
  return path.join(localSettingsFolder(), "PreferredCYYZPdcPlugin.json");
}

function installDestination(selectedPath) {
  return destination(selectedPath, defaultParentFolder());
}

function discoveredInstalledPluginFolder() {
  const euroScopeRoot = defaultParentFolder();
  const candidates = [];
  const addCandidate = (folder, priority) => {
    if (!folder) return;
    const configPath = path.join(folder, "PreferredCYYZPdcPlugin.json");
    const dllPath = path.join(folder, "PreferredCYYZPdcPlugin.dll");
    if (!fs.existsSync(configPath) && !fs.existsSync(dllPath)) return;
    let mtime = 0;
    try {
      mtime = Math.max(
        fs.existsSync(configPath) ? fs.statSync(configPath).mtimeMs : 0,
        fs.existsSync(dllPath) ? fs.statSync(dllPath).mtimeMs : 0
      );
    } catch {
      mtime = 0;
    }
    candidates.push({ folder, priority, mtime });
  };

  try {
    for (const entry of fs.readdirSync(euroScopeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      addCandidate(
        path.join(euroScopeRoot, entry.name, "plugins", channel.pluginFolderName),
        0
      );
    }
  } catch {
    // No EuroScope roaming folder yet; fall through to the default below.
  }

  addCandidate(path.join(euroScopeRoot, channel.pluginFolderName), 1);
  candidates.sort((a, b) => a.priority - b.priority || b.mtime - a.mtime);
  return candidates.length ? candidates[0].folder : "";
}

function payloadFolder() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "plugin")
    : path.resolve(__dirname, "..", "..", "build");
}

function payloadFile(name) {
  return path.join(payloadFolder(), name);
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function loadPayloadDefaultConfig() {
  return readJsonIfExists(payloadFile("PreferredCYYZPdcPlugin.json")) || DEFAULT_CONFIG;
}

function normalizeList(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item || "").trim().toUpperCase())
      .filter(Boolean);
  }
  return String(value || "")
    .split(/[\s,;]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

function normalizeReplayCommand(value) {
  let command = String(value || "").trim();
  while (command.startsWith(".")) command = command.slice(1).trim();
  command = command.replace(/\s+/g, " ");
  return command || "replay save";
}

function normalizeTheme(value) {
  const theme = String(value || "current").trim().toLowerCase();
  if (Object.hasOwn(require('./workspace-themes'),theme)) return theme;
  if (theme === "vatcan" || theme === "vatcansitu") return "vatcan";
  if (theme === "navcan" || theme === "navcanada") return "navcan";
  if (theme === "custom") return "custom";
  if (theme === "cpp" || theme === "plugincore" || theme === "plugin_core" || theme === "core") return "plugincore";
  return "current";
}

function normalizeTrackAudioSelection(value) {
  const selected = String(value || "auto").trim().toLowerCase();
  if (selected === "stable" || selected === "1.4.0" || selected === "trackaudio-stable") return "stable";
  if (
    selected === "legacy133" ||
    selected === "legacy" ||
    selected === "legacy-stable" ||
    selected === "stable133" ||
    selected === "1.3.3" ||
    selected === "trackaudio-legacy"
  ) return "legacy133";
  if (selected === "beta" || selected === "1.4.0-beta.6" || selected === "trackaudio-beta") return "beta";
  return "auto";
}

function clampInteger(value, min, max, fallback) {
  const numeric = Number.parseInt(value, 10);
  if (Number.isNaN(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

function normalizeConfig(raw) {
  const base = structuredClone(DEFAULT_CONFIG);
  const payloadDefault = loadPayloadDefaultConfig();
  const merged = {
    ...base,
    ...payloadDefault,
    ...(raw || {}),
    runway_assignments: {
      west: {
        ...base.runway_assignments.west,
        ...(payloadDefault.runway_assignments && payloadDefault.runway_assignments.west),
        ...(raw && raw.runway_assignments && raw.runway_assignments.west)
      },
      east: {
        ...base.runway_assignments.east,
        ...(payloadDefault.runway_assignments && payloadDefault.runway_assignments.east),
        ...(raw && raw.runway_assignments && raw.runway_assignments.east)
      }
    }
  };

  for (const kind of ['bridge','hoppie']) {
    const key = 'pdc_template_'+kind;
    merged[key] = pdcTemplates.validate(merged[key] || pdcTemplates.defaults[kind]);
  }
  merged.station_code = String(merged.station_code || "CYYZ").trim().toUpperCase();
  merged.poll_seconds = clampInteger(merged.poll_seconds, 45, 75, 60);
  merged.audio_replay_seconds = clampInteger(merged.audio_replay_seconds, 60, 600, 180);
  merged.audio_replay_tx_radio_intensity = clampInteger(merged.audio_replay_tx_radio_intensity, 0, 100, 70);
  merged.audio_replay_capture_mode = "process";
  merged.audio_replay_processes = String(merged.audio_replay_processes || "trackaudio.exe").trim() || "trackaudio.exe";
  merged.audio_replay_folder = String(merged.audio_replay_folder || "Recordings").trim() || "Recordings";
  merged.audio_replay_save_command = normalizeReplayCommand(merged.audio_replay_save_command);
  merged.trackaudio_version = normalizeTrackAudioSelection(merged.trackaudio_version);
  merged.airport_direction = String(merged.airport_direction || "WEST").trim().toUpperCase();
  merged.operation = String(merged.operation || "DUALS").trim().toUpperCase();
  merged.ui_theme = normalizeTheme(merged.ui_theme);
  merged.arrival_assignment_enabled = Number(merged.arrival_assignment_enabled) === 1 ? 1 : 0;
  merged.arrival_assignment_flow = ['west', 'east', 'north', 'south'].includes(merged.arrival_assignment_flow) ? merged.arrival_assignment_flow : 'west';
  merged.runway_assignment_config = ["east", "west"].includes(merged.runway_assignment_config)
    ? merged.runway_assignment_config : "off";
  if (merged.runway_assignment_config !== "off") {
    merged.airport_direction = merged.runway_assignment_config.toUpperCase();
    merged.operation = "DUALS";
  }
  merged.duals_mode = merged.runway_assignment_config === "east" ? "05"
    : merged.runway_assignment_config === "west" ? "23" : "off";
  delete merged.no_non_conforming_departures;
  merged.runway_assignments.west["23"] = normalizeList(merged.runway_assignments.west["23"]);
  merged.runway_assignments.west["24R"] = normalizeList(merged.runway_assignments.west["24R"]);
  merged.runway_assignments.east["05"] = normalizeList(merged.runway_assignments.east["05"]);
  merged.runway_assignments.east["06L"] = normalizeList(merged.runway_assignments.east["06L"]);
  return merged;
}

function configPathForInstall(installFolder) {
  return path.join(installFolder, "PreferredCYYZPdcPlugin.json");
}

function loadConfig(installFolder) {
  const installed = readJsonIfExists(configPathForInstall(installFolder));
  assertDestination(installFolder, installed);
  const local = readJsonIfExists(localSettingsPath());
  if (installed) return normalizeConfig({...installed,...(Object.hasOwn(require('./workspace-themes'),local?.ui_theme)?{ui_theme:local.ui_theme}:{})});
  if (local) return normalizeConfig(local);
  return normalizeConfig(loadPayloadDefaultConfig());
}

function saveLocalConfig(config) {
  fs.mkdirSync(localSettingsFolder(), { recursive: true });
  fs.writeFileSync(localSettingsPath(), JSON.stringify(normalizeConfig(config), null, 2), "utf8");
}

function saveInstalledConfig(installFolder, config) {
  assertDestination(installFolder, readJsonIfExists(configPathForInstall(installFolder)));
  fs.mkdirSync(installFolder, { recursive: true });
  const target = configPathForInstall(installFolder);
  fs.writeFileSync(target + ".tmp", JSON.stringify({ ...normalizeConfig(config), build_channel: channel.test ? 'test' : 'production' }, null, 2), "utf8");
  fs.renameSync(target + ".tmp", target);
}

function appExecutablePath() {
  return process.execPath;
}

function getInitialState(readOnly=false) {
  const launchFolder = commandLinePluginFolder();
  const discoveredFolder = launchFolder ? "" : discoveredInstalledPluginFolder();
  const initialFolder = launchFolder || discoveredFolder || defaultParentFolder();
  const installFolder = installDestination(initialFolder);
  const startupConfig = normalizeConfig({ ...loadConfig(installFolder), runway_assignment_config: "off" });
  if(!readOnly){
    if (fs.existsSync(configPathForInstall(installFolder))) saveInstalledConfig(installFolder, startupConfig);
    saveLocalConfig(startupConfig);
  }
  return {
    isTestBuild: buildInfo.zyzBuildChannel === 'test',
    appDisplayName: channel.name,
    pluginFolderName: channel.pluginFolderName,
    appVersion: buildInfo.version,
    updatePreferences: updates.readPreferences(updatePreferencesPath()),
    defaultParentFolder: installFolder,
    localSettingsFolder: localSettingsFolder(),
    installFolder,
    payloadFolder: payloadFolder(),
    appPath: appExecutablePath(),
    installed: fs.existsSync(path.join(installFolder, "PreferredCYYZPdcPlugin.dll")),
    config: startupConfig,
    customTheme: loadCustomTheme()
  };
}

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  const backup = `${filePath}.backup-${stamp}`;
  fs.copyFileSync(filePath, backup);
  return backup;
}

function copyPayloadFile(name, destinationFolder, preserve) {
  const source = payloadFile(name);
  if (!fs.existsSync(source)) throw new Error(`Missing packaged plugin payload: ${name}`);
  const target = path.join(destinationFolder, name);
  if (preserve && fs.existsSync(target)) return { name, preserved: true };
  fs.copyFileSync(source, target);
  return { name, preserved: false };
}

function processIsRunning(exeName) {
  const processName = String(exeName || "").replace(/\.exe$/i, "");
  if (!processName) return false;
  try {
    const command = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `$p = Get-Process -Name ${JSON.stringify(processName)} -ErrorAction SilentlyContinue; if ($p) { 'RUNNING' }`
    ];
    const output = childProcess.execFileSync("powershell.exe", command, {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    if (output.toUpperCase().includes("RUNNING")) return true;
  } catch {
    // Fall back to tasklist below.
  }

  try {
    const output = childProcess.execFileSync("tasklist.exe", ["/FI", `IMAGENAME eq ${exeName}`], {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    return output.toLowerCase().includes(exeName.toLowerCase());
  } catch {
    return false;
  }
}

function fileVersion(filePath) {
  try {
    const command = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `[Diagnostics.FileVersionInfo]::GetVersionInfo(${JSON.stringify(filePath)}).FileVersion`
    ];
    return childProcess.execFileSync("powershell.exe", command, {
      windowsHide: true,
      encoding: "utf8"
    }).trim();
  } catch {
    return "";
  }
}

const TRACK_AUDIO_TAPS = {
  stable: {
    label: "stable 1.4.0",
    version: "1.4.0",
    packagedFile: "TrackAudioTap-1.4.0-afv_native.dll",
    devPath: ["build", "TrackAudioTap140", "out", "afv_native.dll"]
  },
  legacy133: {
    label: "legacy stable 1.3.3",
    version: "1.3.3",
    packagedFile: "TrackAudioTap-1.3.3-afv_native.dll",
    devPath: ["build", "TrackAudioTapStable", "out", "afv_native.dll"]
  },
  beta: {
    label: "beta 1.4.0-beta.6",
    version: "1.4.0-beta.6",
    packagedFile: "TrackAudioTap-1.4.0-beta.6-afv_native.dll",
    devPath: ["build", "TrackAudioTap", "out", "afv_native.dll"]
  }
};

function tapKeyForInstalledVersion(version) {
  const normalized = String(version || "").trim();
  for (const [key, tap] of Object.entries(TRACK_AUDIO_TAPS)) {
    if (tap.version === normalized) return key;
  }
  return null;
}

function supportedTrackAudioVersionsText() {
  return "TrackAudio stable 1.4.0, legacy stable 1.3.3, or beta 1.4.0-beta.6";
}

function trackAudioTapSourceForKey(key) {
  const tap = TRACK_AUDIO_TAPS[key];
  if (!tap) return null;
  return app.isPackaged
    ? path.join(payloadFolder(), tap.packagedFile)
    : path.resolve(__dirname, "..", "..", ...tap.devPath);
}

function sha256File(filePath) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").toUpperCase();
  } catch {
    return "";
  }
}

function trackAudioRoot() {
  return path.join(localAppData(), "Programs", "trackaudio");
}

function trackAudioModuleTargets(root) {
  return [
    path.join(
      root,
      "resources",
      "app.asar.unpacked",
      "node_modules",
      "trackaudio-afv",
      "build",
      "Release",
      "afv_native.dll"
    ),
    path.join(root, "afv_native.dll")
  ].filter((target, index, self) => self.indexOf(target) === index);
}

function inspectTrackAudioTap(selection = "auto") {
  const selected = normalizeTrackAudioSelection(selection);
  const root = trackAudioRoot();
  const executable = path.join(root, "trackaudio.exe");
  const installed = fs.existsSync(executable);
  const installedVersion = installed ? fileVersion(executable) : "";
  const detectedKey = tapKeyForInstalledVersion(installedVersion);
  const selectedKey = selected === "auto" ? detectedKey : selected;
  const selectedTap = selectedKey ? TRACK_AUDIO_TAPS[selectedKey] : null;
  const source = selectedKey ? trackAudioTapSourceForKey(selectedKey) : null;
  const sourceExists = !!source && fs.existsSync(source);
  const sourceHash = sourceExists ? sha256File(source) : "";
  const running = processIsRunning("trackaudio.exe");
  const targets = installed
    ? trackAudioModuleTargets(root).map((target) => {
        const exists = fs.existsSync(target);
        const hash = exists ? sha256File(target) : "";
        return {
          path: target,
          exists,
          patched: !!sourceHash && exists && hash === sourceHash,
          hash
        };
      })
    : [];
  const existingTargets = targets.filter((target) => target.exists);

  let supported = installed && !!selectedTap && sourceExists;
  let message = "";
  if (!installed) {
    supported = false;
    message = `TrackAudio is not installed in Local AppData. Install ${supportedTrackAudioVersionsText()} first.`;
  } else if (!detectedKey) {
    supported = false;
    message = `TrackAudio ${installedVersion || "unknown"} is installed, but this replay tap currently supports ${supportedTrackAudioVersionsText()}.`;
  } else if (selected !== "auto" && selectedTap && selectedTap.version !== installedVersion) {
    supported = false;
    message = `Settings selected TrackAudio ${selectedTap.label} (${selectedTap.version}), but installed TrackAudio is ${installedVersion}. Change the selection or install that TrackAudio version.`;
  } else if (!sourceExists) {
    supported = false;
    message = `The packaged ${selectedTap.label} TrackAudio tap is missing. Rebuild or reinstall this settings app.`;
  } else if (existingTargets.length === 0) {
    message = `TrackAudio ${installedVersion} is installed but its native audio module is missing. Click Apply or Repair to recreate it.`;
  } else if (existingTargets.every((target) => target.patched)) {
    message = `TrackAudio ${installedVersion} ${selectedTap.label} tap is installed. Replay can capture processed controller TX.`;
  } else if (running) {
    message = `TrackAudio ${installedVersion} is running. Close TrackAudio before applying or repairing the tap.`;
  } else {
    message = `TrackAudio ${installedVersion} ${selectedTap.label} tap needs to be applied or repaired. This usually happens after reinstalling TrackAudio.`;
  }

  return {
    installed,
    installedVersion,
    selected,
    selectedKey,
    supported,
    running,
    source,
    sourceExists,
    sourceHash,
    targets,
    ready: supported && existingTargets.length > 0 && existingTargets.every((target) => target.patched),
    message
  };
}

function installTrackAudioTap(selection = "auto") {
  const status = inspectTrackAudioTap(selection);
  if (!status.supported || status.running) return status.message;

  const backups = [];
  let installed = 0;
  for (const tapTarget of status.targets) {
    try {
      fs.mkdirSync(path.dirname(tapTarget.path), { recursive: true });
      const backup = backupFile(tapTarget.path);
      fs.copyFileSync(status.source, tapTarget.path);
      ++installed;
      if (backup) backups.push(path.basename(backup));
    } catch (error) {
      console.warn(`Failed to install TrackAudio tap to ${tapTarget.path}:`, error?.message || error);
    }
  }

  if (installed === 0) {
    return `TrackAudio ${status.installedVersion} tap could not be applied. Close TrackAudio and try Apply / repair TrackAudio tap again.`;
  }
  return `TrackAudio ${status.installedVersion} private processed-TX tap installed to ${installed} native module file(s)${backups.length ? `; backups created: ${backups.length}` : ""}.`;
}

function installEuroScopePayload(parentFolder, config) {
  const destination = installDestination(parentFolder);
  fs.mkdirSync(destination, { recursive: true });

  // Migrate only supporting files; never install or load a second conflict DLL.
  const legacyConflict = path.join(path.dirname(destination), 'CZYZConflictAlert');
  for (const name of ['CZYZConflictAlert.ini','aircraft_wake.csv','parallel_approaches.txt','speed_restrictions.csv','wake_separation.csv','caution_chime.wav','urgent_alert.wav']) {
    const oldFile=path.join(legacyConflict,name),newFile=path.join(destination,name);
    if(fs.existsSync(oldFile)&&!fs.existsSync(newFile))fs.copyFileSync(oldFile,newFile);
  }
  const copied = FILES_TO_INSTALL.map((file) => copyPayloadFile(file.name, destination, file.preserve));
  const merged = normalizeConfig({
    ...loadConfig(destination),
    ...config,
    settings_app_path: appExecutablePath()
  });
  saveInstalledConfig(destination, merged);

  const tapStatus = channel.test ? 'Test plugin installed separately. TrackAudio repair is available only through its explicit button.' : installTrackAudioTap(merged.trackaudio_version);
  return {
    destination,
    copied,
    tapStatus,
    config: merged
  };
}

function recordingsFolder(installFolder, config) {
  const folder = String(config.audio_replay_folder || "Recordings");
  if (/^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith("\\\\")) return folder;
  return path.join(installFolder, folder);
}

function listRecordings(installFolder, config) {
  const folder = recordingsFolder(installFolder, config);
  if (!fs.existsSync(folder)) return { folder, files: [] };
  const files = fs.readdirSync(folder)
    .filter((name) => name.toLowerCase().endsWith(".wav"))
    .map((name) => {
      const filePath = path.join(folder, name);
      const stat = fs.statSync(filePath);
      return {
        name,
        path: filePath,
        size: stat.size,
        mtimeMs: stat.mtimeMs
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { folder, files };
}

function statisticsFolder(installFolder) {
  return path.join(installFolder, "Statistics");
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseWorksheetRows(xml, worksheetName) {
  const rows = [];
  const worksheetRegex = /<Worksheet\b([^>]*)>([\s\S]*?)<\/Worksheet>/g;
  let worksheetMatch = null;
  while ((worksheetMatch = worksheetRegex.exec(xml))) {
    const attributes = worksheetMatch[1] || "";
    const nameMatch = attributes.match(/\bss:Name="([^"]*)"/) || attributes.match(/\bName="([^"]*)"/);
    const name = decodeXml(nameMatch && nameMatch[1]);
    if (name !== worksheetName) continue;

    const worksheetXml = worksheetMatch[2] || "";
    const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/g;
    let rowMatch = null;
    while ((rowMatch = rowRegex.exec(worksheetXml))) {
      const values = [];
      const cellRegex = /<Cell\b[^>]*>\s*<Data\b[^>]*>([\s\S]*?)<\/Data>\s*<\/Cell>/g;
      let cellMatch = null;
      while ((cellMatch = cellRegex.exec(rowMatch[1] || ""))) {
        values.push(decodeXml(cellMatch[1]).trim());
      }
      if (values.length) rows.push(values);
    }
    break;
  }
  return rows;
}

function rowsToObjects(rows) {
  if (!rows || rows.length < 2) return [];
  const headers = rows[0].map((header) => String(header || "").trim());
  return rows.slice(1).map((row) => {
    const item = {};
    headers.forEach((header, index) => {
      item[header] = row[index] || "";
    });
    return item;
  });
}

function parseStatisticsSpreadsheet(filePath) {
  const xml = fs.readFileSync(filePath, "utf8");
  const summaryRows = parseWorksheetRows(xml, "Summary");
  const summary = {};
  for (const row of summaryRows.slice(1)) {
    if (row[0]) summary[row[0]] = row[1] || "";
  }

  const numericSummaryKeys = [
    "Aircraft cleared",
    "Aircraft departed",
    "Aircraft landed",
    "Total movements",
    "Session hours",
    "Average movements per hour"
  ];
  for (const key of numericSummaryKeys) {
    if (Object.prototype.hasOwnProperty.call(summary, key)) {
      const parsed = Number.parseFloat(summary[key]);
      summary[key] = Number.isFinite(parsed) ? parsed : 0;
    }
  }

  return {
    summary,
    events: rowsToObjects(parseWorksheetRows(xml, "Movements")),
    trafficVolume: rowsToObjects(parseWorksheetRows(xml, "Traffic Volume"))
  };
}

function listStatistics(installFolder) {
  const folder = statisticsFolder(installFolder);
  if (!fs.existsSync(folder)) {
    return { folder, files: [], latest: null };
  }

  const files = fs.readdirSync(folder)
    .filter((name) => /^CYYZ_Statistics_.*\.xml$/i.test(name) || name.toLowerCase().endsWith(".xml"))
    .map((name) => {
      const filePath = path.join(folder, name);
      const stat = fs.statSync(filePath);
      return {
        name,
        path: filePath,
        size: stat.size,
        mtimeMs: stat.mtimeMs
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  let latest = null;
  if (files[0]) {
    try {
      latest = {
        ...files[0],
        ...parseStatisticsSpreadsheet(files[0].path)
      };
    } catch (error) {
      latest = {
        ...files[0],
        summary: {},
        events: [],
        trafficVolume: [],
        parseError: error.message
      };
    }
  }

  return { folder, files, latest };
}

async function saveLatestStatistics(installFolder) {
  const stats = listStatistics(installFolder);
  if (!stats.latest) {
    throw new Error("No statistics spreadsheet has been exported yet. Connect to the network in EuroScope or use .STATS EXPORT first.");
  }

  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Save latest CYYZ statistics spreadsheet",
    defaultPath: path.join(os.homedir(), "Downloads", stats.latest.name),
    filters: [
      { name: "Excel XML spreadsheet", extensions: ["xml"] },
      { name: "All files", extensions: ["*"] }
    ]
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  fs.copyFileSync(stats.latest.path, result.filePath);
  return { canceled: false, path: result.filePath };
}


function createWindow() {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 720,
    minWidth: 780,
    minHeight: 590,
    autoHideMenuBar: true,
    backgroundColor: "#101316",
    title: buildInfo.displayName || 'ZYZTools test',
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "index.html"));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

const updatePreferencesPath = () => path.join(app.getPath('userData'), 'update-stream.json');
function selectedUpdateStream() {
  return updates.readPreferences(updatePreferencesPath()).stream;
}
let checkingStartupUpdate = false;
let appPolicy;
let policyAdminPassword;
let policyAdminSession=0;
function policyAnnouncement(value) {
  const folder=path.join(app.getPath('appData'),'ZYZTools','Announcements');
  const target=path.join(folder,channel.test?'test.txt':'regular.txt');
  try{
    fs.mkdirSync(folder,{recursive:true});
    const announcement=value.announcement;
    const raw=announcement?require('node:crypto').createHash('sha256').update(JSON.stringify(announcement)).digest('hex')+'\n'+Math.floor(announcement.until/1000)+'\n'+announcement.message.replace(/[\u0000-\u001f\u007f]/g,' '):'';
    if(fs.existsSync(target)&&fs.readFileSync(target,'utf8')===raw)return;
    fs.writeFileSync(target+'.tmp',raw,'utf8');fs.renameSync(target+'.tmp',target);
  }catch{/* An unavailable local bridge must not interrupt controlling. */}
}
function windowsPolicyAdminPassword(){
  const saved=path.join(app.getPath('userData'),'admin-enrollment.bin');
  if(fs.existsSync(saved)){
    try{
      if(!safeStorage.isEncryptionAvailable())throw Error();
      const key=safeStorage.decryptString(fs.readFileSync(saved));
      if(!/^[a-f0-9]{64}$/i.test(key))throw Error();
      return Promise.resolve(key);
    }catch{return Promise.reject(Error('This saved Windows enrollment cannot be read. Forget it and enroll again.'));}
  }
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const command="$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $file=Join-Path $env:LOCALAPPDATA 'ZYZTools/Private/global-admin-key.clixml'; if(Test-Path -LiteralPath $file -PathType Leaf){(Import-Clixml -LiteralPath $file).GetNetworkCredential().Password}";
  return new Promise((resolve,reject)=>childProcess.execFile(ps,['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:5000,maxBuffer:2048},(error,stdout)=>{
    const key=stdout.trim();
    if(error||!/^[a-f0-9]{64}$/i.test(key))reject(Error('This Windows account has not been enrolled for administration.'));
    else resolve(key);
  }));
}
const updateFolder = release => path.join(app.getPath('userData'), 'updates', release.tag);
async function startEssentialUpdate() {
  // The development app must never replace itself with the consumer installer.
  if (channel.test || updates.readPreferences(updatePreferencesPath()).paused) return false;
  try {
    const release = await updates.check(updates.DEFAULT_REPOSITORY, app.getVersion(), undefined, selectedUpdateStream(), { essentialOnly: true });
    if (!release.available) return false;
    let notice;
    try {
      notice = await require('./essential-update-notice').showEssentialUpdateNotice(BrowserWindow, null, channel.name);
      const installer = await updates.download(release, updateFolder(release), undefined, notice.progress);
      await notice.beforeInstall();
      await new Promise((resolve, reject) => {
        const child = childProcess.spawn(installer, updates.essentialInstallerArgs(release.tag), { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      return true;
    } catch (error) {
      notice?.close();
      const answer = await dialog.showMessageBox({
        type: 'warning', title: 'Essential update could not install',
        message: 'The automatic update could not be downloaded or started.',
        detail: error.message + '\n\nYou can open the official release page to download the installer manually. Leave antivirus protection enabled.',
        buttons: ['Continue to app', 'Open official release'], defaultId: 1, cancelId: 0
      });
      if (answer.response === 1) await shell.openExternal('https://github.com/' + updates.DEFAULT_REPOSITORY + '/releases/tag/' + encodeURIComponent(release.tag));
    }
  } catch (error) { console.warn('Startup update check:', error.message); }
  return false;
}
app.whenReady().then(async () => {
  if (!ownsInstance) return;
  checkingStartupUpdate = true;
  const installing = await startEssentialUpdate();
  checkingStartupUpdate = false;
  if (installing) { app.quit(); return; }
  createWindow();
  if(!(await runtimeState()).blocked)ensureDiscordPresence();
  runtimeTimer=setInterval(async()=>{
    const value=await runtimeState(),signature=JSON.stringify(value);
    if(value.running&&!value.blocked&&runtimeFolder){
      const cfg=readJsonIfExists(path.join(runtimeFolder,'PreferredCYYZPdcPlugin.json'));
      if(cfg)refreshRadarFeed(runtimeFolder,cfg);
    }
    if(signature!==lastRuntimeNotice&&mainWindow&&!mainWindow.isDestroyed()){
      lastRuntimeNotice=signature;mainWindow.webContents.send('runtime:changed',value);
    }
  },2000);
  appPolicy = new (require('./app-policy').AppPolicyClient)({
    file:path.join(app.getPath('userData'),'app-policy-cache.json'),
    onChange: value => { policyAnnouncement(value);if(mainWindow && !mainWindow.isDestroyed())mainWindow.webContents.send('appPolicy:changed',value); }
  });
  policyAnnouncement(appPolicy.snapshot());
  appPolicy.start();
});

app.on("window-all-closed", () => {
  if (!checkingStartupUpdate && process.platform !== "darwin") app.quit();
});

app.on('before-quit', () => { aeroView.stop();try{aeroViewWriteWind(runtimeFolder,null);}catch{} clearInterval(runtimeTimer);appPolicy?.stop();trainingCommandBridge.close();instructorClient.disconnect();trainingTunnel.stop();trainingConnector.stop();trainingMultiplayer.stop();localTraining.stop();discordPresence?.stop().catch(() => {}); });
guarded('runtime:status',(_event,folder)=>{
  if(typeof folder==='string'&&folder)runtimeFolder=installDestination(folder);
  return runtimeState();
});
const launchPresetsFile=()=>path.join(app.getPath('userData'),'euroscope-launch.json');
function launchConfig(){
  const raw=readJsonIfExists(launchPresetsFile());
  if(raw)return require('./euroscope-launch').normalize(raw);
  const exe=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','EuroScope','EuroScope.exe');
  return {exe:fs.existsSync(exe)?exe:'',presets:[],selected:''};
}
guarded('launch:state',()=>({config:launchConfig(),displays:screen.getAllDisplays().map((d,i)=>({id:String(d.id),label:d.label||'Monitor '+(i+1),width:d.workArea.width,height:d.workArea.height}))}));
guarded('launch:pick',async(_event,kind)=>{
  const types={exe:['EuroScope executable','exe'],profile:['EuroScope profile','prf'],asr:['EuroScope radar display','asr']};
  if(!Object.hasOwn(types,kind))throw Error('Invalid file type.');
  const [name,extension]=types[kind];
  const result=await dialog.showOpenDialog(mainWindow,{title:'Choose '+name,properties:['openFile'],filters:[{name,extensions:[extension]}]});
  return result.canceled?'':result.filePaths[0];
});
guarded('launch:save',(_event,value)=>{
  const config=require('./euroscope-launch').normalize(value);
  const file=launchPresetsFile();
  fs.writeFileSync(file+'.tmp',JSON.stringify(config,null,2));fs.renameSync(file+'.tmp',file);return config;
});
let launchingEuroScope=false;
guarded('launch:open',async(_event,id)=>{
  if(launchingEuroScope)throw Error('A launch is already in progress.');
  launchingEuroScope=true;
  try{return await require('./euroscope-launch').launch(launchConfig(),id,{screen});}
  finally{launchingEuroScope=false;}
});
guarded('appPolicy:state',()=>appPolicy?.snapshot());
guarded('appPolicy:redeem',(_event,code)=>appPolicy.redeem(code));
guarded('appPolicy:adminSignIn',async(_event,provided,remember=false)=>{
  const session=++policyAdminSession;
  const key=provided??await windowsPolicyAdminPassword();
  const result=await appPolicy.admin(key,{action:'status'});
  if(session!==policyAdminSession)throw Error('Admin sign-in was canceled.');
  if(remember===true){
    if(!safeStorage.isEncryptionAvailable())throw Error('Windows-encrypted credential storage is not available.');
    const file=path.join(app.getPath('userData'),'admin-enrollment.bin');
    fs.writeFileSync(file+'.tmp',safeStorage.encryptString(key));fs.renameSync(file+'.tmp',file);
  }
  policyAdminPassword=key;return result;
});
guarded('appPolicy:adminSignOut',()=>{policyAdminSession++;policyAdminPassword=undefined;});
guarded('appPolicy:adminForget',()=>{policyAdminSession++;policyAdminPassword=undefined;const file=path.join(app.getPath('userData'),'admin-enrollment.bin');if(fs.existsSync(file))fs.unlinkSync(file);});
guarded('appPolicy:admin',(_event,action)=>{
  if(!policyAdminPassword)throw Error('Sign in to administer ZYZTools.');
  return appPolicy.admin(policyAdminPassword,action);
});
guarded('discord:load', async (_event, folder) => {
  const service = ensureDiscordPresence(folder);
  return { config: service.config, status: service.status, preview: service.preview };
});
guarded('discord:save', async (_event, folder, value) => {
  appPolicy?.assert('discord');
  const target = installDestination(folder);
  assertDestination(target, readJsonIfExists(configPathForInstall(target)));
  const service = ensureDiscordPresence();
  service.save({ ...value, pluginFolder: target }, target);
  await service.tick();
  return { config: service.config, status: service.status, preview: service.preview };
});

guarded("app:initialState", async () => {const status=await runtimeState();return {...getInitialState(status.blocked),runtime:status};});
guarded('training:action',async(_event,action,value)=>{
  if(action==='captureStatus'){
   const dir=localTraining.replay.folder;
   if(!fs.existsSync(path.join(dir,'live.enabled')))return 'Recording off';
   const latest=fs.readdirSync(dir).filter(f=>/^\d{13}-live-\d+\.zyzr$/.test(f))
    .reduce((time,f)=>Math.max(time,fs.statSync(path.join(dir,f)).mtimeMs),0);
   return Date.now()-latest<15000?'Recording · receiving traffic':latest?'Last frame: '+new Date(latest).toLocaleString():'Waiting for EuroScope. Check the matching DLL is loaded and the scope is connected.';
  }
  if(action==='liveReplay'){
   appPolicy?.assert('replay');appPolicy?.assert('replayCapture');
   const dir=localTraining.replay.folder,flag=path.join(dir,'live.enabled');
   if(value===true){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(flag,'on');}
   if(value===false)fs.rmSync(flag,{force:true});
   return fs.existsSync(flag);
  }
  if(['load','demo','start'].includes(action))appPolicy?.assert('localTraining');
  if(['routePreview','speedRules'].includes(action))appPolicy?.assert('scenarioBuilder');
  if(action==='status')return localTraining.status();
  if(action==='replay'){
   appPolicy?.assert('localTraining');
   if(value.op==='open'&&String(value.id).includes('-live-')){
    appPolicy?.assert('replayPlayback');
    if(trainingMultiplayer.server||trainingMultiplayer.starting||trainingTunnel.status().running)throw Error('Stop shared hosting before opening local traffic recordings.');
   }
   if(value.sessionId!==localTraining.sessionId)throw Error('Session changed. Refresh first.');
   const result=localTraining.replay.control(value);markPlayback();return result;
  }
  if(action==='updateRate')return localTraining.updateRate(value);
  if(action==='speedProfile')return localTraining.speedProfile(value.profile,value.group);
  if(action==='load')return localTraining.load(prepareTraining(value));
  if(action==='start')return localTraining.start(6809);
  if(action==='demo')return localTraining.load(require('./training-demo.json'));
  if(action==='run')return localTraining.run();
  if(action==='pause')return localTraining.pause();
  if(action==='reset')return localTraining.reset();
  if(action==='stop'){trainingTunnel.stop();trainingMultiplayer.stop();return localTraining.stop();}
  if(action==='command')return localTraining.command(value?.callsign,value?.command);
  if(action==='amend')return localTraining.amend(value?.callsign,value?.fields);
  if(action==='routePreview')return require('./training-routes').expandRoute(value?.aircraft||value,getTrainingSector(),value?.waypoints||localTraining.scenario.waypoints);
  if(action==='speedDefaults')return require('./training-speed-data');
  if(action==='speedRules'){
    if(localTraining.server)throw Error('Stop the server before changing scenario speed rules.');
    return localTraining.load({...localTraining.scenario,speedRules:require('./training-flight').normalizeSpeedRules(value)});
  }
  throw Error('Unknown local training action.');
});
guarded('training:save',async(_event,value)=>{
  appPolicy?.assert('scenarioBuilder');
  appPolicy?.assert('scenarioExport');
  const scenario=require('./local-training').normalize(prepareTraining(value));
  const result=await dialog.showSaveDialog(mainWindow,{title:'Export initial training scenario',defaultPath:path.join(app.getPath('documents'),scenario.name.replace(/[^A-Za-z0-9_-]/g,'_')+'.zyztraining.json'),filters:[{name:'ZYZTools training',extensions:['json']}]});
  if(result.canceled||!result.filePath)return false;
  fs.writeFileSync(result.filePath,JSON.stringify(scenario,null,2),'utf8');return true;
});
guarded('training:load',async()=>{
  appPolicy?.assert('localTraining');
  appPolicy?.assert('scenarioImport');
  if(localTraining.server)throw Error('Stop the local server before importing a scenario.');
  const result=await dialog.showOpenDialog(mainWindow,{title:'Import training / EuroScope SweatBox scenario',properties:['openFile'],filters:[{name:'Training scenarios',extensions:['json','txt']}]});
  if(result.canceled)return null;
  const scenario=await readTrainingImport(result.filePaths[0]);return scenario?localTraining.load(scenario):null;
});
guarded('training:sector',async(_event,choose=false)=>{
  if(choose)appPolicy?.assert('scenarioBuilder');
  if(choose==='clearAsr'){const data={...getTrainingSector()};delete data.profile;fs.writeFileSync(sectorFile(),JSON.stringify(data),'utf8');trainingSector=data;}
  else if(choose==='asr'){
    if(!getTrainingSector().geometry?.length)throw Error('Import your sector file again first so named display layers are available.');
    const result=await dialog.showOpenDialog(mainWindow,{title:'Use EuroScope ASR display selections',defaultPath:path.join(process.env.APPDATA||app.getPath('documents'),'EuroScope'),properties:['openFile'],filters:[{name:'EuroScope radar screen',extensions:['asr']}]});
    if(!result.canceled){const file=result.filePaths[0];if(fs.statSync(file).size>5*1024*1024)throw Error('ASR file exceeds 5 MB.');const profile=require('./training-sector').parseAsr(fs.readFileSync(file,'utf8'),path.basename(file));const data={...getTrainingSector(),profile};fs.writeFileSync(sectorFile(),JSON.stringify(data),'utf8');trainingSector=data;}
  }
  else if(choose===true){
    const result=await dialog.showOpenDialog(mainWindow,{title:'Import sector fixes and map geometry',defaultPath:path.join(process.env.APPDATA||app.getPath('documents'),'EuroScope'),properties:['openFile','multiSelections'],filters:[{name:'EuroScope sector',extensions:['sct','sct2']}]});
    if(!result.canceled){const data=require('./training-sector').importSectors(result.filePaths);fs.mkdirSync(app.getPath('userData'),{recursive:true});fs.writeFileSync(sectorFile(),JSON.stringify(data),'utf8');trainingSector=data;}
  }
  const data=getTrainingSector();return {...data,navPointCount:data.navPoints?.length||0,airwayCount:data.airways?.length||0,procedureCount:data.procedures?.length||0,navPoints:undefined,airways:undefined,procedures:undefined};
});
guarded('training:multiplayer',async(_event,action,value)=>{
 if(localTraining.replay.tape?.live&&['hostStart','start','tunnelStart','inviteCopy'].includes(action))throw Error('Live traffic recordings are local playback only.');
 if(['inviteJoin','connectorStart'].includes(action))appPolicy?.assert('trainingStudent');
 if(['hostStart','start','tunnelStart','inviteCopy'].includes(action)){appPolicy?.assert('localTraining');appPolicy?.assert('trainingHost');}
 if(action==='inviteCopy'){const t=trainingTunnel.status();if(t.state!=='ready'||!trainingMultiplayer.server)throw Error('Wait for the internet tunnel to be ready.');require('electron').clipboard.writeText(await hostCodes.copy(t.url,trainingMultiplayer.token));return {copied:true};}
 if(action==='invitePaste')return {invite:require('./training-directory').code(require('electron').clipboard.readText())};
 if(action==='copyConnectorAddress'){if(!trainingConnector.server)throw Error('Join the host first.');require('electron').clipboard.writeText(trainingConnector.host);return {copied:true};}
 if(action==='inviteJoin'){if(localTraining.server)throw Error('Stop your local training server before joining a remote host.');const input=String(value?.invite||'').trim();return trainingConnector.start(await require('./training-directory').resolveCode(input));}
 if(action==='hostStart'){
  if(trainingConnector.server||trainingConnector.starting)throw Error('Stop the remote connector before hosting.');
  if(!localTraining.scenario.aircraft.length)throw Error('Import/create a scenario or Load demo before hosting.');
  if(!localTraining.server)await localTraining.start(6809);
  await trainingMultiplayer.start();if(!trainingTunnel.status().running)await trainingTunnel.start();
  return {training:localTraining.status(),shared:trainingMultiplayer.status(),tunnel:trainingTunnel.status()};
 }
 if(action==='hostStop'){trainingTunnel.stop();trainingMultiplayer.stop();return localTraining.stop();}
 if(action==='tunnelStatus')return trainingTunnel.status();
 if(action==='tunnelStart')return trainingTunnel.start();
 if(action==='tunnelStop')return trainingTunnel.stop();
 if(action==='tunnelCopy'){const s=trainingTunnel.status();if(s.state!=='ready'||!s.url)throw Error('Wait for the tunnel to connect.');require('electron').clipboard.writeText(s.url);return s;}
 if(action==='connectorStatus')return trainingConnector.status();
 if(action==='connectorStop'){trainingCommandBridge.disable();return trainingConnector.stop();}
 if(action==='connectorStart'){if(localTraining.server)throw Error('Stop your local training server before joining a remote host.');throw Error('Use the student join code.');}
 if(action==='status')return trainingMultiplayer.status();
 if(action==='stop'){trainingTunnel.stop();return trainingMultiplayer.stop();}
 if(action==='start'){
  return trainingMultiplayer.start();
 }
 if(action==='open'){if(!trainingMultiplayer.server)throw Error('Start shared control first.');await shell.openExternal(trainingMultiplayer.status().url);return trainingMultiplayer.status();}
 throw Error('Unknown multiplayer action.');
});
guarded('training:instructor',async(event,action,value={})=>{
 if(event.sender!==mainWindow?.webContents||event.senderFrame!==mainWindow.webContents.mainFrame)throw Error('Invalid sender.');
 if(['connect','restore','upload','connectEuroScope','studentInvite','action'].includes(action))appPolicy?.assert('trainingInstructor');
 if(action==='upload')appPolicy?.assert('scenarioImport');
 if(action==='status')return instructorClient.status();
 if(action==='connect')return instructorClient.connect(value.pairing,value.remember===true);
 if(action==='restore')return instructorClient.restore();
 if(action==='disconnect'){trainingCommandBridge.disable();return instructorClient.disconnect(value.forget===true);}
 if(action==='euroScopeSelection')return trainingCommandBridge.selection();
 if(action==='importPublished' || action==='exportPublished'){
  appPolicy?.assert('trainingInstructor');
  const filters=[{name:'Published waypoint speeds',extensions:['json']}];
  const validate=require('./training-flight').importSpeedRules;
  if(action==='importPublished'){
   const pick=await dialog.showOpenDialog(mainWindow,{title:'Import published waypoint speeds',filters,properties:['openFile']});
   if(pick.canceled)return null;
   const file=pick.filePaths[0];
   if(fs.statSync(file).size>4194304)throw Error('Speed file exceeds 4 MB.');
   return validate(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
  }
  const speedRules=validate(value.speedRules);
  const pick=await dialog.showSaveDialog(mainWindow,{title:'Export published waypoint speeds',defaultPath:'Published-speeds.json',filters});
  if(pick.canceled)return null;
  fs.writeFileSync(pick.filePath,JSON.stringify({speedRules},null,2)+'\n');
  return true;
 }
 if(action==='situSync'){appPolicy?.assert('trainingInstructor');return trainingCommandBridge.situSync(value?.enabled);}
 if(action==='speedPresets')return trainingCommandBridge.speedPresets(value);
 if(action==='controlPresets')return trainingCommandBridge.controlPresets(value);
 if(action==='namedControlSlots')return trainingCommandBridge.namedControlSlots(value);
 if(action==='altitudePresets')return trainingCommandBridge.altitudePresets(value);
 if(action==='prediction'){const result=trainingCommandBridge.prediction(value.minutes);await trainingCommandBridge.refresh();return result;}
 if(action==='state')return instructorClient.state();
 if(action==='aircraft')return instructorClient.aircraft(value.slot);
 if(action==='upload'){
  const r=await dialog.showOpenDialog(mainWindow,{title:'Upload training / EuroScope SweatBox scenario',filters:[{name:'Training scenarios',extensions:['json','txt']}],properties:['openFile']});if(r.canceled)return {canceled:true};
  const scenario=await readTrainingImport(r.filePaths[0]);if(!scenario)return {canceled:true};return instructorClient.action(value.slot,'import',value.epoch,{scenario});
 }
 if(action==='connectEuroScope'){
  if(localTraining.server)throw Error('Stop the local practice server before connecting to your server PC.');
  if(trainingConnector.server||trainingConnector.starting)throw Error('A EuroScope connector is already active. Disconnect it under Student before switching servers.');
  const state=await instructorClient.state(),slot=state.slots.find(s=>s.id===value.slot);if(slot?.engineMode==='euroscope')throw Error('Update the server app and restart this slot in ZYZTools mode. Native mode has been removed.');
  const result=await instructorClient.action(value.slot,'studentInvite',value.epoch);const s=await trainingConnector.start(require('./training-invite').parseInvite(result.invite));
  try{await trainingCommandBridge.bind(value.slot);}catch(e){trainingConnector.stop();trainingCommandBridge.disable();throw e;}require('electron').clipboard.writeText(s.address);
  await dialog.showMessageBox(mainWindow,{type:'info',title:'Instructor EuroScope view ready',message:'Server address copied: '+s.address,detail:'In EuroScope disconnect any old session, choose the normal direct connection, leave Connect to VATSIM UNCHECKED, use dummy credentials and a unique instructor callsign. Paste '+s.address+' as Server (port 6809). Keep ZYZTools running. This joins the selected server’s traffic; it does not transfer simulation to your PC.'});return {...s,engineMode:'zyztools'};
 }
 if(action==='studentInvite'){const code=await instructorClient.studentCode(value.slot,value.epoch);require('electron').clipboard.writeText(code);return {copied:true};}
 if(action==='action'){
  const binding=trainingCommandBridge.binding;
  const result=await instructorClient.action(value.slot,value.action,value.epoch,value.payload);
  if(value.action==='command'&&binding&&binding===trainingCommandBridge.binding&&binding.slot===value.slot){
   const peers=[...trainingConnector.peers.values()].filter(p=>p.controller&&!p.socket.destroyed);
   const peer=peers.find(p=>p.controller===result.instructorCallsign)||peers[0];
   if(peer)trainingCommandBridge.syncAccepted(value.payload,value.payload.command.toUpperCase(),result,peer);
  }
  return result;
 }
 throw Error('Unknown instructor action.');
});
guarded('conflict:zones',async (_event,folder,value)=>{
  appPolicy?.assert('conflictSettings');
  const target=installDestination(folder);
  assertDestination(target,readJsonIfExists(configPathForInstall(target)));
  return require('./ca-zones')(target,value);
});
guarded('conflict:load', async (_event, folder) => {
  const target=installDestination(folder);
  assertDestination(target, readJsonIfExists(configPathForInstall(target)));
  const settings=require('./conflict-settings');
  return {config:settings.load(target),snapshot:settings.snapshot(target),zones:require('./ca-zones')(target)};
});
guarded('conflict:save', async (_event, folder, config) => {
  appPolicy?.assert('conflictSettings');
  const target=installDestination(folder);
  assertDestination(target, readJsonIfExists(configPathForInstall(target)));
  const settings=require('./conflict-settings');
  return {config:settings.save(target,config),snapshot:settings.snapshot(target)};
});
guarded('conflict:sound', async (_event, folder, kind) => {
  appPolicy?.assert('conflictSettings');
  if(!['caution','urgent'].includes(kind))throw Error('Unknown alert sound.');
  const target=installDestination(folder);
  assertDestination(target, readJsonIfExists(configPathForInstall(target)));
  const result=await dialog.showOpenDialog(mainWindow,{title:'Choose conflict alert PCM WAV',properties:['openFile'],filters:[{name:'WAV audio',extensions:['wav']}]});
  if(result.canceled)return {canceled:true};
  const source=result.filePaths[0], bytes=fs.readFileSync(source);
  if(bytes.length<44||bytes.length>20*1024*1024||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw Error('Choose a valid WAV smaller than 20 MB.');
  fs.mkdirSync(target,{recursive:true});
  const output=path.join(target,kind==='caution'?'caution_chime.wav':'urgent_alert.wav');
  if(path.resolve(source)!==path.resolve(output))fs.copyFileSync(source,output);
  return {path:output};
});
function loadCustomTheme() {
  try { return require('./custom-theme').normalize(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'custom-theme.json'), 'utf8'))); }
  catch { return require('./custom-theme').normalize(); }
}
guarded('theme:saveCustom', async (_event, value) => {
  const theme = require('./custom-theme').normalize(value);
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const target = path.join(app.getPath('userData'), 'custom-theme.json');
  fs.writeFileSync(target + '.tmp', JSON.stringify(theme));
  fs.renameSync(target + '.tmp', target);
  return theme;
});
guarded("test:tokenSettings", async () => shell.openExternal('https://github.com/settings/personal-access-tokens/new'));
guarded("test:publish", async (_event, options = {}) => {
  if (!channel.test) throw new Error("Beta publishing is available only in ZYZTools test.");
  if (publicationInProgress) throw new Error("A beta publication is already running.");
  let token = String(options.token || "").trim() || publishingAuth.load(app.getPath("userData"), safeStorage);
  if (!token) return { needsAuth: true };
  if (options.remember && !safeStorage?.isEncryptionAvailable()) throw new Error("Secure storage is unavailable. Leave Remember access unchecked.");
  publicationInProgress = true;
  try {
    const installer = app.isPackaged ? path.join(process.resourcesPath, 'Publishing/ZYZTools-Setup.exe') : path.join(__dirname, '../../installer/dist/production/ZYZTools-Setup.exe');
    if (!fs.existsSync(installer)) throw new Error('Bundled publishing installer is missing. Reinstall the current test build.');
    const sourcePath = app.isPackaged ? path.join(process.resourcesPath, "TestSourceSnapshot.json") : path.join(__dirname, "../../build/TestSourceSnapshot.json");
    const snapshot = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
    const result = await publishTest({ token, version: app.getVersion(), installer, snapshot, stream: options.stream, essential: options.essential === true });
    if (options.remember) {
      try { publishingAuth.save(app.getPath("userData"), token, safeStorage); }
      catch { result.authWarning = "Beta published, but GitHub access could not be remembered."; }
    }
    return result;
  } finally { token = null; publicationInProgress = false; }
});
let releaseHistoryTags=new Set();
guarded('updates:history',async (_event,stream)=>{
 const list=await updates.releaseHistory(stream);
 releaseHistoryTags=new Set(list.map(r=>r.tag));return list;
});
guarded('updates:openRelease',async (_event,tag)=>{
 if(!releaseHistoryTags.has(tag))throw Error('Load the release list and select a version first.');
 const older=updates.newer(app.getVersion(),tag);
 if(older&&!channel.test){
  const {response}=await dialog.showMessageBox(mainWindow,{
   type:'warning', message:'Open an older version?',
   detail:'ZYZTools will pause automatic essential updates for builds that support this setting. Older installers released before this feature may ignore the pause. Manual update checks remain available.',
   buttons:['Cancel','Pause updates and open release'], defaultId:0,cancelId:0
  });
  if(response!==1)return updates.readPreferences(updatePreferencesPath());
  updates.savePreferences(updatePreferencesPath(),{paused:true});
 }
 await shell.openExternal('https://github.com/'+updates.DEFAULT_REPOSITORY+'/releases/tag/'+encodeURIComponent(tag));
 return updates.readPreferences(updatePreferencesPath());
});
guarded('updates:preferences',(_event,paused)=>{
 if(typeof paused!=='boolean')throw Error('Choose whether to pause automatic updates.');
 return updates.savePreferences(updatePreferencesPath(),{paused});
});
guarded("updates:check", async (_event, stream) => {
  stream = stream === 'beta' ? 'beta' : stream === 'stable' ? 'stable' : selectedUpdateStream();
  if (selectedUpdateStream() !== stream) {
    updates.savePreferences(updatePreferencesPath(),{stream});
  }
  checkedRelease = await updates.check(updates.DEFAULT_REPOSITORY, app.getVersion(), undefined, stream, {preferEssential: !channel.test});
  if (channel.test) return { available: false, message: checkedRelease.message + ' Developer app stays separate; publishing includes the consumer installer.' };
  return { tag: checkedRelease.tag, available: checkedRelease.available, essential: checkedRelease.essential, message: checkedRelease.message, currentVersionPublished: checkedRelease.currentVersionPublished };
});
let updateDownloadInProgress = false;
let stagedEssentialUpdate;
async function openUpdateInstaller(installer, essentialTag) {
  if (essentialTag) {
    await new Promise((resolve, reject) => {
      const child = childProcess.spawn(installer, updates.essentialInstallerArgs(essentialTag), { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    setImmediate(() => app.quit());
    return;
  }
  const error = await shell.openPath(installer);
  if (error) throw new Error(error);
  setImmediate(() => app.quit());
}
guarded("updates:download", async (_event, tag) => {
  const release = checkedRelease;
  if (channel.test || !release?.available || release.tag !== tag) throw new Error('Check again for the current update.');
  if (updateDownloadInProgress) throw new Error('An update is already downloading.');
  updateDownloadInProgress = true;
  try {
    const installer = await updates.download(release, updateFolder(release), undefined, percent => {
      if (!_event.sender.isDestroyed()) _event.sender.send('updates:progress', {tag,percent});
    });
    if (release.essential) stagedEssentialUpdate = release;
    else await openUpdateInstaller(installer);
    return { essential: release.essential };
  } finally { updateDownloadInProgress = false; }
});
guarded("updates:installStaged", async (_event, tag) => {
  const release = stagedEssentialUpdate;
  if (channel.test || !release || release.tag !== tag || checkedRelease?.tag !== tag || !checkedRelease.essential) throw new Error('Download the current essential update first.');
  if (updateDownloadInProgress) throw new Error('An update action is already in progress.');
  updateDownloadInProgress = true;
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', message: 'Install the essential update now?',
      detail: 'ZYZTools will close. If you are controlling or running training, choose Later and install after your session.',
      buttons: ['Later', 'Install now'], defaultId: 0, cancelId: 0
    });
    if (response !== 1) return { installing: false };
    await openUpdateInstaller(await updates.download(checkedRelease, updateFolder(release)), release.tag);
    return { installing: true };
  } finally { updateDownloadInProgress = false; }
});
guarded("plugin:action", async (_event, folder, action, callsign) => {
  loadConfig(folder);
  return sendPluginAction(folder, action, callsign);
});
ipcMain.handle('departureDesk:action', async (event, action, ip) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw Error('Invalid sender.');
  if (action === 'stop') departureDesk.stop();
  else if (action === 'start') {
    await runtimeState();
    const folder = runtimeFolder;
    await departureDesk.authorize(folder);
    if (!fs.existsSync(path.join(folder, 'PreferredCYYZPdcPlugin.dll'))) throw Error('Install the EuroScope plugin first.');
    return departureDesk.start(folder, ip);
  } else if (action !== 'status') throw Error('Unknown departure desk action.');
  return departureDesk.status();
});
guarded('aeroview:action',async(event,action)=>{
 if(event.sender!==mainWindow?.webContents||event.senderFrame!==mainWindow.webContents.mainFrame)throw Error('Invalid sender.');
 if(action==='open')aeroView.start();
 else if(action==='stop')aeroView.stop();
 else if(action!=='status')throw Error('Unknown AeroView action.');
 const feed=aeroView.snapshot();
 try{aeroViewWriteWind(runtimeFolder,feed);}catch{}
 return {status:aeroView.status,atis:feed?.atis||{}};
});
guarded("fixwatch:take", () => {
  if(!pendingFixWatch)return null;
  activeFixWatch=pendingFixWatch;pendingFixWatch=null;
  return {fix:activeFixWatch.fix};
});
guarded("fixwatch:apply", async (_event, fields) => {
  const current=activeFixWatch;
  if(!current||current.fix!==fields?.fix)throw Error("Pick the waypoint again in EuroScope.");
  const radius=Number(fields.radius),scope=String(fields.scope),stars=String(fields.stars||"").toUpperCase().replace(/\s+/g,"");
  if(!Number.isFinite(radius)||radius<0||radius>100||!["ALL","PICK","STAR"].includes(scope)||
     (scope==="STAR"&&!/^[A-Z][A-Z0-9]{1,9}(,[A-Z][A-Z0-9]{1,9})*$/.test(stars)))throw Error("Check the aircraft scope, STAR names and alert radius.");
  await sendPluginAction(current.folder,"fixwatch",current.fix+" "+Number(radius.toFixed(3))+" "+scope+(scope==="STAR"?" "+stars:""));
  if(activeFixWatch===current)activeFixWatch=null;
  return {ok:true};
});

guarded("folder:browseParent", async (_event, currentPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose the EuroScope parent folder",
    defaultPath: currentPath || defaultParentFolder(),
    properties: ["openDirectory", "createDirectory"]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return {
    canceled: false,
    parentFolder: result.filePaths[0],
    installFolder: installDestination(result.filePaths[0])
  };
});

guarded("config:load", async (_event, installFolder) => loadConfig(installFolder));

function enforcePolicyConfig(previous,next){
  const groups={
    operations:['pdc_template_bridge','pdc_template_hoppie','runway_assignment_config','arrival_assignment_enabled','arrival_assignment_flow','confirm_every_pdc','pdc_sound_enabled','ifr_sound_enabled','send_sound_enabled'],
    hoppie:['hoppie_enabled','hoppie_logon_code','station_code','poll_seconds'],
    sidMatrix:['runway_assignments'],
    replay:Object.keys(DEFAULT_CONFIG).filter(k=>k.startsWith('audio_replay_')||k==='trackaudio_version')
  };
  for(const [feature,keys] of Object.entries(groups))
    if(keys.some(key=>JSON.stringify(previous[key])!==JSON.stringify(next[key])))appPolicy?.assert(feature);
}
guarded("config:saveLocal", async (_event, config) => {
  const normalized = normalizeConfig(config);
  enforcePolicyConfig(normalizeConfig(readJsonIfExists(localSettingsPath())||{}),normalized);
  saveLocalConfig(normalized);
  return normalized;
});

function refreshRadarFeed(folder,config){
  const wx=weatherSettings(config);
  if(wx.radar_weather_layers&1)radarFeed.tick(folder,wx.radar_weather_altitude,wx.radar_weather_mode);
}
guarded('radar:weatherSettings',async (_event,folder,settings)=>{
  const installFolder=installDestination(folder);
  const wx=weatherSettings(settings);
  const target=configPathForInstall(installFolder);
  const previous=readJsonIfExists(target);
  if(previous&&fs.existsSync(path.join(installFolder,'PreferredCYYZPdcPlugin.dll'))){
    assertDestination(installFolder,previous);
    fs.writeFileSync(target+'.wx.tmp',JSON.stringify({...previous,...wx},null,2),'utf8');
    fs.renameSync(target+'.wx.tmp',target);
    runtimeFolder=installFolder;
    if((await runtimeState()).running)refreshRadarFeed(installFolder,wx);
    return {settings:wx,linked:true};
  }
  saveLocalConfig({...readJsonIfExists(localSettingsPath()),...wx});
  return {settings:wx,linked:false};
});
guarded("config:saveInstalled", async (_event, installFolder, config) => {
  const previous = loadConfig(installFolder);
  const normalized = normalizeConfig({
    ...config,
    settings_app_path: appExecutablePath()
  });
  enforcePolicyConfig(previous,normalized);
  saveInstalledConfig(installFolder, normalized);
  try{appPolicy?.assert('replay');appPolicy?.assert('replayCapture');}catch{return normalized;}

  // If the user saved an installed config that toggles audio replay, try to
  // bring the replay helper in line with the saved setting so changes take
  // effect immediately from the settings app.
  try {
    const helperPath = path.join(installFolder, "PreferredCYYZAudioReplay.exe");
    const replayRuntimeChanged =
      Number(previous.audio_replay_enabled) !== Number(normalized.audio_replay_enabled) ||
      previous.audio_replay_seconds !== normalized.audio_replay_seconds ||
      previous.audio_replay_capture_mode !== normalized.audio_replay_capture_mode ||
      previous.audio_replay_processes !== normalized.audio_replay_processes ||
      previous.audio_replay_folder !== normalized.audio_replay_folder;

    const startHelper = async () => {
      if (fs.existsSync(helperPath)) {
        const args = [
          "--seconds", String(Math.max(30, Math.min(normalized.audio_replay_seconds, 600))),
          "--tx-radio-intensity", String(Math.max(0, Math.min(normalized.audio_replay_tx_radio_intensity ?? 70, 100))),
          "--mode", normalized.audio_replay_capture_mode || "process",
          "--processes", normalized.audio_replay_processes || "trackaudio.exe",
          "--output", recordingsFolder(installFolder, normalized)
        ];
        const child = childProcess.spawn(helperPath, args, {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        child.unref();
      }
    };

    const helperStatusMatchesConfig = (status) =>
      String(status || "").includes(`window ${Math.max(30, Math.min(normalized.audio_replay_seconds, 600))} sec`) &&
      String(status || "").includes(`controller radio ${Math.max(0, Math.min(normalized.audio_replay_tx_radio_intensity ?? 70, 100))}%`);

    const restartHelper = async () => {
      try {
        await sendAudioReplayCommand("shutdown");
        await new Promise((resolve) => setTimeout(resolve, 250));
      } catch {
        // Not running or not responding; the next start attempt is enough.
      }
      await startHelper();
    };

    if (normalized.audio_replay_enabled) {
      if (replayRuntimeChanged) {
        await restartHelper();
      } else {
        try {
          const status = await sendAudioReplayCommand("status");
          if (!helperStatusMatchesConfig(status)) {
            if (status.includes(`window ${normalized.audio_replay_seconds} sec`))
              await sendAudioReplayCommand(`intensity ${normalized.audio_replay_tx_radio_intensity}`);
            else await restartHelper();
          }
        } catch {
          await startHelper();
        }
      }
    } else {
      // Try to shut down a running helper if present.
      try {
        await sendAudioReplayCommand("shutdown");
      } catch {
        // If the helper isn't responding, best-effort: ignore.
      }
    }
  } catch (e) {
    throw new Error(`Settings saved, but replay could not apply them: ${e.message}. Install/update the EuroScope plugin payload and try again.`);
  }

  return normalized;
});

guarded("plugin:install", async (_event, parentFolder, config) => {
  await dllGuard.assertInstallable(installDestination(parentFolder));
  const result=installEuroScopePayload(parentFolder,config);runtimeFolder=result.destination;return result;
});

guarded("trackAudio:status", async (_event, selection) => inspectTrackAudioTap(selection));

guarded("trackAudio:applyTap", async (_event, selection) => {
  const applyMessage = installTrackAudioTap(selection);
  return {
    ...inspectTrackAudioTap(selection),
    applyMessage
  };
});

guarded("folder:open", async (_event, folder) => {
  if (!folder) return false;
  fs.mkdirSync(folder, { recursive: true });
  await shell.openPath(folder);
  return true;
});

guarded("recordings:list", async (_event, installFolder, config) => listRecordings(installFolder, normalizeConfig(config)));

guarded("recordings:play", async (_event, filePath) => {
  appPolicy?.assert('replay');appPolicy?.assert('replayPlayback');
  if (!filePath || !fs.existsSync(filePath)) throw new Error("Recording file is missing.");
  await shell.openPath(filePath);
  return true;
});

guarded("statistics:list", async (_event, installFolder) => listStatistics(installFolder));
guarded("statistics:open", async (_event, filePath) => {
  appPolicy?.assert('statistics');
  if (!filePath || !fs.existsSync(filePath)) throw new Error("Statistics spreadsheet is missing.");
  await shell.openPath(filePath);
  return true;
});

guarded("statistics:saveLatest", async (_event, installFolder) => {appPolicy?.assert('statistics');return saveLatestStatistics(installFolder);});

guarded("audioReplay:command", async (_event, command) => {
  const operation=String(command).trim().toLowerCase();
  if(!['status','stop'].includes(operation))appPolicy?.assert('replay');
  if(/^(save|start)\b/.test(operation))appPolicy?.assert('replayCapture');
  return sendAudioReplayCommand(command);
});
