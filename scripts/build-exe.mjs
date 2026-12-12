// Build A80RT-Configurator.exe (single-file standalone Windows executable).
// Embeds all files in dist/ into the .exe via .NET embedded resources and compiles with csc.exe.
// Run: node scripts/build-exe.mjs
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {deflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {iconPng} from './make-icons.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// 1. Generate multi-size .ico from existing PNG icons (PNG-in-ICO format, Windows Vista+)
function makeIco() {
  const png192 = fs.readFileSync(path.join(distDir, 'icons', 'icon-192.png'));
  const png512 = fs.readFileSync(path.join(distDir, 'icons', 'icon-512.png'));
  // Small sizes are drawn for their pixel size (bigger glyph, thicker arrow) so the taskbar,
  // title bar and tray do not shrink the 192 px image themselves.
  const images = [
    ...[16, 20, 24, 32, 40, 48, 64].map(s => ({w: s, h: s, data: iconPng(s)})),
    {w: 192, h: 192, data: png192},
    {w: 0, h: 0, data: png512}, // 0 means 256+ in ICO header
  ];
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, idx) => {
    const base = 6 + idx * 16;
    header[base] = img.w;
    header[base + 1] = img.h;
    header[base + 2] = 0;
    header[base + 3] = 0;
    header.writeUInt16LE(1, base + 4);
    header.writeUInt16LE(32, base + 6);
    header.writeUInt32LE(img.data.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += img.data.length;
  });
  return Buffer.concat([header, ...images.map(i => i.data)]);
}

// 2. Pack all dist/ files into a compact binary bundle
function packAssets() {
  const files = fs.readdirSync(distDir, {recursive: true})
    .map(f => f.replaceAll('\\', '/'))
    .filter(f => fs.statSync(path.join(distDir, f)).isFile())
    .sort();
  const entries = [];
  const chunks = [];
  for (const rel of files) {
    const raw = fs.readFileSync(path.join(distDir, rel));
    const compressed = deflateRawSync(raw, {level: 9});
    const keyBuf = Buffer.from('/' + rel, 'utf8');
    const hdr = Buffer.alloc(10);
    hdr.writeUInt16LE(keyBuf.length, 0);
    hdr.writeUInt32LE(raw.length, 2);
    hdr.writeUInt32LE(compressed.length, 6);
    chunks.push(hdr, keyBuf, compressed);
    entries.push(`/${rel} (${raw.length}B)`);
  }
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(files.length, 0);
  return {bundle: Buffer.concat([countBuf, ...chunks]), count: files.length};
}

const buildDir = path.join(root, '.build-exe');
const nativeDir = path.join(root, 'scripts', 'native');
const webview2Dir = path.join(root, 'vendor', 'webview2');
fs.mkdirSync(buildDir, {recursive: true});

const icoPath = path.join(buildDir, 'app.ico');
const bundlePath = path.join(buildDir, 'assets.bin');
const csPath = path.join(buildDir, 'A80RTConfigurator.cs');
const exePath = path.resolve(root, process.env.A80RT_BUILD_OUTPUT || 'A80RT-Configurator.exe');

fs.writeFileSync(icoPath, makeIco());
const {bundle, count} = packAssets();
fs.writeFileSync(bundlePath, bundle);

const csSource = `// Auto-generated standalone executable for A80RT Configurator ${pkg.version}
using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("A80RT Configurator")]
[assembly: AssemblyDescription("Leobog A80RT / A80RT U Configurator + Global Hotkeys")]
[assembly: AssemblyProduct("A80RT Configurator")]
[assembly: AssemblyVersion("${pkg.version.split("-")[0]}.0")]
[assembly: AssemblyFileVersion("${pkg.version.split("-")[0]}.0")]

namespace A80RT {
    internal sealed class ClientState {
        public readonly BlockingCollectionQueue Queue = new BlockingCollectionQueue();
        public bool Ready;
        public long Active;
        // Highest /hotkeys/state sequence number seen from this window; older POSTs that arrive late are dropped.
        public long Seq;
    }

    // Highest /hotkeys/state sequence number of a window whose event stream closed, and when.
    internal sealed class SeqMark {
        public long Seq;
        public long Ticks;
    }

    internal sealed class BlockingCollectionQueue {
        private readonly Queue<string> _q = new Queue<string>();
        private readonly object _lock = new object();
        public void Put(string item) {
            lock (_lock) { _q.Enqueue(item); Monitor.PulseAll(_lock); }
        }
        public bool TryTake(int timeoutMs, out string item) {
            lock (_lock) {
                if (_q.Count == 0) Monitor.Wait(_lock, timeoutMs);
                if (_q.Count > 0) { item = _q.Dequeue(); return true; }
                item = ""; return false;
            }
        }
    }

    internal sealed class HotkeyBinding {
        public string Preset;
        public string Label;
        public string Keys;
    }

    // Global hotkeys. Bindings come from the app window (/hotkeys/bindings); defaults
    // Ctrl+Alt+1/2 stay active until a window sends its list. Apply must run on the
    // thread that created this window (RegisterHotKey is thread-bound).
    internal sealed class HotkeyWindow : NativeWindow, IDisposable {
        private const int WM_HOTKEY = 0x0312;
        private const uint MOD_ALT = 0x0001;
        private const uint MOD_CONTROL = 0x0002;
        private const uint MOD_SHIFT = 0x0004;
        private const uint MOD_WIN = 0x0008;
        private const uint MOD_NOREPEAT = 0x4000;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        public readonly List<string> Registered = new List<string>();
        public readonly List<string> Failed = new List<string>();
        public readonly List<HotkeyBinding> Bindings = new List<HotkeyBinding>();
        private readonly Dictionary<int, HotkeyBinding> _ids = new Dictionary<int, HotkeyBinding>();
        private readonly Action<string, string> _onHotkey;
        private readonly bool _enabled;
        private int _nextId = 1;

        public HotkeyWindow(Action<string, string> onHotkey, bool registerHotkeys) {
            _onHotkey = onHotkey;
            _enabled = registerHotkeys;
            CreateHandle(new CreateParams());
            List<HotkeyBinding> defaults = new List<HotkeyBinding>();
            defaults.Add(new HotkeyBinding { Preset = "lol", Label = "LoL", Keys = "Ctrl+Alt+1" });
            defaults.Add(new HotkeyBinding { Preset = "apex", Label = "Apex", Keys = "Ctrl+Alt+2" });
            Apply(defaults);
        }

        // "Ctrl+Alt+K" -> modifiers + virtual key. Needs Ctrl, Alt or Win.
        public static bool TryParse(string keys, out uint mods, out uint vk) {
            mods = 0; vk = 0;
            if (string.IsNullOrEmpty(keys)) return false;
            string[] parts = keys.Split('+');
            for (int i = 0; i < parts.Length - 1; i++) {
                if (parts[i] == "Ctrl") mods |= MOD_CONTROL;
                else if (parts[i] == "Alt") mods |= MOD_ALT;
                else if (parts[i] == "Shift") mods |= MOD_SHIFT;
                else if (parts[i] == "Win") mods |= MOD_WIN;
                else return false;
            }
            string key = parts[parts.Length - 1];
            if (key.Length == 1 && ((key[0] >= 'A' && key[0] <= 'Z') || (key[0] >= '0' && key[0] <= '9'))) vk = (uint)key[0];
            else if (key.Length >= 2 && key.Length <= 3 && key[0] == 'F') {
                int n;
                if (!int.TryParse(key.Substring(1), out n) || n < 1 || n > 24) return false;
                vk = (uint)(0x6F + n);
            } else return false;
            return (mods & (MOD_CONTROL | MOD_ALT | MOD_WIN)) != 0;
        }

        public void Apply(List<HotkeyBinding> bindings) {
            foreach (int id in _ids.Keys) { try { UnregisterHotKey(Handle, id); } catch {} }
            _ids.Clear(); Registered.Clear(); Failed.Clear(); Bindings.Clear();
            foreach (HotkeyBinding b in bindings) {
                uint mods, vk;
                if (b == null || string.IsNullOrEmpty(b.Preset) || !TryParse(b.Keys, out mods, out vk)) continue;
                Bindings.Add(b);
                if (!_enabled) continue;
                int id = _nextId++;
                if (_nextId > 0xBFFF) _nextId = 1;
                if (RegisterHotKey(Handle, id, mods | MOD_NOREPEAT, vk)) { _ids[id] = b; Registered.Add(b.Keys); }
                else Failed.Add(b.Keys);
            }
        }

        protected override void WndProc(ref Message m) {
            if (m.Msg == WM_HOTKEY) {
                HotkeyBinding b;
                if (_ids.TryGetValue(m.WParam.ToInt32(), out b)) _onHotkey(b.Preset, b.Label);
            }
            base.WndProc(ref m);
        }

        public void Dispose() {
            foreach (int id in _ids.Keys) { try { UnregisterHotKey(Handle, id); } catch {} }
            _ids.Clear();
            try { DestroyHandle(); } catch {}
        }
    }

    internal static class Program {
        private static readonly Dictionary<string, byte[]> Assets = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        private static readonly Dictionary<string, ClientState> Listeners = new Dictionary<string, ClientState>();
        private static readonly Dictionary<string, string> Pending = new Dictionary<string, string>();
        // A window's event stream can drop and reconnect (sleep, network hiccup, bridge restart of
        // the stream). Its POST sequence keeps counting across that, so the highest number seen is
        // kept for a while after the stream closes: a delayed older POST that lands right after the
        // reconnect is still dropped. Bounded by age and count so departed windows cannot pile up.
        private static readonly Dictionary<string, SeqMark> DepartedSeqs = new Dictionary<string, SeqMark>();
        private const int DepartedSeqLimit = 256;
        private static readonly long DepartedSeqTtlTicks = TimeSpan.FromMinutes(10).Ticks;
        private static readonly object LockObj = new object();
        private static readonly Regex ClientRe = new Regex("^[A-Za-z0-9_-]{8,64}$");
        private static readonly string RunId = Guid.NewGuid().ToString("N").Substring(0, 8);
        private static long _eventSeq = 0;
        private static long _activitySeq = 0;
        private const int DefaultPort = 8787;
        private static int _port = DefaultPort;
        private static bool _sound = true;
        private static bool _testTrigger = false;
        private static HotkeyWindow _hotkeyWin;
        private static NotifyIcon _tray;
        private static bool _forceBrowser;
        private static Control _invoker;
        private static Icon _appIcon;

        public static void TrayHint(string text) {
            try { if (_tray != null) _tray.ShowBalloonTip(3500, "A80RT Configurator", text, ToolTipIcon.Info); } catch {}
        }
        // Pin bàn phím do cửa sổ app báo qua /hotkeys/state (byte 17 khối 0x10, chỉ khi đầu thu).
        // One immutable report replaces the old (value, stale, ticks) fields, so the tray timer
        // never mixes fields from two reports. Owner = the app window whose keyboard it is.
        // At = when the keyboard was actually read (ms since 1970, from the window), not when the
        // report arrived: heartbeats and focus re-send an old reading and must not look newer.
        private sealed class BatteryReport {
            public readonly int Value; public readonly bool Stale; public readonly long Ticks; public readonly string Owner; public readonly long At;
            public BatteryReport(int value, bool stale, long ticks, string owner, long at) { Value = value; Stale = stale; Ticks = ticks; Owner = owner; At = at; }
        }
        private static BatteryReport _batteryReport = new BatteryReport(-1, false, 0, null, 0);
        private static int _batteryShown = -2;
        private static int _batteryWarned = 101;
        // Reading time of the newest reading already checked for low-battery balloons.
        private static long _batteryWarnedAt = 0;
        private static Icon _baseIcon;
        private static IntPtr _batteryHicon = IntPtr.Zero;
        private const string BaseTrayText = "A80RT Configurator";
        private static ToolStripMenuItem _hkItem;
        private static ToolStripMenuItem _autoStartItem;
        [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr handle);

        [STAThread]
        private static int Main(string[] args) {
            bool noHotkeys = false;
            bool noBrowser = false;
            bool startInTray = false;
            string selfTestOut = null;
            EmbeddedAssemblies.Install();
            for (int i = 0; i < args.Length; i++) {
                string a = args[i];
                if (a == "--browser") { _forceBrowser = true; continue; }
                if (a == "--user-data" && i + 1 < args.Length) { NativeShell.UserDataFolder = args[++i]; continue; }
                if (a == "--remote-debugging" && i + 1 < args.Length) { int dbg; if (int.TryParse(args[++i], out dbg)) NativeShell.RemoteDebuggingPort = dbg; continue; }
                if (a == "--hid-selftest" && i + 1 < args.Length) { selfTestOut = args[++i]; continue; }
                if (a == "--port" && i + 1 < args.Length) int.TryParse(args[++i], out _port);
                else if (a == "--no-hotkeys") noHotkeys = true;
                else if (a == "--no-sound") _sound = false;
                else if (a == "--no-browser") noBrowser = true;
                else if (a == "--start-in-tray") startInTray = true;
                else if (a == "--create-shortcut") { CreateDesktopShortcut(false); return 0; }
                else if (a == "--test-trigger") { _testTrigger = true; noBrowser = true; }
            }

            if (selfTestOut != null) {
                using (var w = new StreamWriter(selfTestOut, false, new UTF8Encoding(false))) {
                    Console.SetOut(w);
                    try { return HidSelfTest.Run(); } catch (Exception ex) { Console.WriteLine("error: " + ex); return 1; }
                }
            }
            // One app per Windows session, whatever --port says: two instances could both open
            // the keyboard and overwrite each other's writes. Test runs keep per-port names.
            string instanceSuffix = _testTrigger ? "_" + _port : "";
            string mutexName = "Local\\\\A80RTConfigurator" + instanceSuffix;
            string showEventName = "Local\\\\A80RTConfigurator_show" + instanceSuffix;
            bool createdNew;
            using (Mutex mutex = new Mutex(true, mutexName, out createdNew)) {
                if (!createdNew && !_testTrigger) {
                    if (startInTray) return 0;
                    // Another instance owns the keyboard: ask it to show its window.
                    try {
                        EventWaitHandle show;
                        if (EventWaitHandle.TryOpenExisting(showEventName, out show)) { show.Set(); show.Dispose(); return 0; }
                    } catch {}
                    OpenBrowserWindow("http://localhost:" + _port + "/");
                    return 0;
                }

                LoadEmbeddedAssets();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                // UI-thread invoker: hotkey (re)registration and reads of the binding list.
                _invoker = new Control();
                IntPtr invokerHandle = _invoker.Handle;
                _hotkeyWin = new HotkeyWindow((preset, label) => Dispatch(preset, label), !noHotkeys);

                TcpListener server = new TcpListener(IPAddress.Loopback, _port);
                try {
                    server.Start();
                } catch (Exception ex) {
                    if (!_testTrigger) {
                        if (startInTray) return 1;
                        // Only hand over to the port's owner when it is an A80RT bridge; otherwise say why.
                        if (PortServesA80RT(_port)) OpenBrowserWindow("http://localhost:" + _port + "/");
                        else MessageBox.Show("Cổng " + _port + " đang được chương trình khác dùng nên A80RT Configurator không khởi động được. Đóng chương trình đó, hoặc chạy A80RT-Configurator.exe --port <số cổng khác>.", "A80RT Configurator", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return 0;
                    }
                    Console.Error.WriteLine(ex.Message);
                    return 1;
                }

                Thread acceptThread = new Thread(() => AcceptLoop(server)) { IsBackground = true };
                acceptThread.Start();

                string url = "http://localhost:" + _port + "/";
                if (!_testTrigger) {
                    SetupTray(url);
                    var showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, showEventName);
                    new Thread(() => {
                        while (showEvent.WaitOne()) {
                            try { _invoker.BeginInvoke((MethodInvoker)delegate { OpenAppWindow(url); }); } catch {}
                        }
                    }) { IsBackground = true }.Start();
                    if (!noBrowser) OpenAppWindow(url, startInTray);
                }

                Application.Run();
                try { server.Stop(); } catch {}
                if (_tray != null) { _tray.Visible = false; _tray.Dispose(); }
                if (_batteryHicon != IntPtr.Zero) { DestroyIcon(_batteryHicon); _batteryHicon = IntPtr.Zero; }
                if (_hotkeyWin != null) _hotkeyWin.Dispose();
                return 0;
            }
        }

        private const string RunKeyPath = "Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run";
        private const string RunValueName = "A80RT Configurator";

        // A custom --port (e.g. 8787 is taken on this PC) must survive sign-in, or startup would
        // land on the default port again.
        private static string AutoStartCommand() {
            string command = "\\"" + Application.ExecutablePath + "\\" --start-in-tray";
            if (_port != DefaultPort && _port > 0 && _port < 65536) command += " --port " + _port.ToString();
            return command;
        }

        // Starts with Windows only when the Run entry launches this exe quietly in the tray.
        private static bool AutoStartEnabled() {
            try {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath)) {
                    string value = key == null ? null : key.GetValue(RunValueName) as string;
                    return string.Equals(value, AutoStartCommand(), StringComparison.OrdinalIgnoreCase);
                }
            } catch { return false; }
        }

        private static bool SetAutoStart(bool enabled) {
            try {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKeyPath)) {
                    if (enabled) key.SetValue(RunValueName, AutoStartCommand(), RegistryValueKind.String);
                    else key.DeleteValue(RunValueName, false);
                }
                return true;
            } catch { return false; }
        }

        private static void CreateDesktopShortcut(bool notify) {
            try {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktop, "A80RT Configurator.lnk");
                string exePath = Application.ExecutablePath;
                string workDir = Path.GetDirectoryName(exePath) ?? desktop;
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { exePath });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { exePath + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "A80RT Configurator" });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                if (notify && _tray != null) {
                    _tray.ShowBalloonTip(2000, "A80RT Configurator", "Đã tạo lối tắt trên màn hình Desktop.", ToolTipIcon.Info);
                }
            } catch {}
        }

        private static void UpdateTrayHotkeys() {
            if (_hkItem == null) return;
            if (_hotkeyWin.Registered.Count > 0) {
                string text = "Phím tắt: " + string.Join(", ", _hotkeyWin.Registered.ToArray());
                _hkItem.Text = text.Length > 120 ? text.Substring(0, 117) + "..." : text;
            } else _hkItem.Text = _hotkeyWin.Failed.Count > 0 ? "Phím tắt toàn cục: đang bị chiếm" : "Phím tắt: chưa gán";
        }

        private static string HotkeyConfigJson() {
            List<object> list = new List<object>();
            foreach (HotkeyBinding b in _hotkeyWin.Bindings)
                list.Add(new Dictionary<string, object> { { "preset", b.Preset }, { "label", b.Label }, { "keys", b.Keys } });
            Dictionary<string, object> body = new Dictionary<string, object>();
            body["hotkeys"] = list;
            body["registered"] = _hotkeyWin.Registered.ToArray();
            body["failed"] = _hotkeyWin.Failed.ToArray();
            body["sound"] = _sound;
            body["bindable"] = true;
            // The exe shows hotkey results as tray balloons, so the page needs no web notifications.
            body["tray"] = true;
            // Start with Windows: the page shows a toggle only when this key is present (exe only).
            body["autostart"] = AutoStartEnabled();
            // Test runs only: lets the bridge tests observe the tray battery without a tray.
            if (_testTrigger) { BatteryReport r = CurrentBattery(); body["battery"] = r.Value; body["batteryStale"] = r.Stale; }
            return new JavaScriptSerializer().Serialize(body);
        }

        private static string OnUiThread(Func<string> work) {
            string result = null;
            _invoker.Invoke((MethodInvoker)delegate { result = work(); });
            return result;
        }

        private static List<HotkeyBinding> ParseBindings(string json) {
            Dictionary<string, object> root = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>;
            object raw;
            object[] items = root != null && root.TryGetValue("bindings", out raw) ? raw as object[] : null;
            if (items == null) return null;
            List<HotkeyBinding> next = new List<HotkeyBinding>();
            foreach (object item in items) {
                Dictionary<string, object> d = item as Dictionary<string, object>;
                if (d == null) continue;
                object p, l, k;
                string preset = d.TryGetValue("preset", out p) ? p as string : null;
                string label = d.TryGetValue("label", out l) ? l as string : null;
                string keys = d.TryGetValue("keys", out k) ? k as string : null;
                uint mods, vk;
                if (string.IsNullOrEmpty(preset) || preset.Length > 40 || !HotkeyWindow.TryParse(keys, out mods, out vk)) continue;
                if (string.IsNullOrEmpty(label)) label = preset;
                if (label.Length > 40) label = label.Substring(0, 40);
                next.Add(new HotkeyBinding { Preset = preset, Label = label, Keys = keys });
                if (next.Count >= 20) break;
            }
            return next;
        }

        private static void SetupTray(string url) {
            Icon ico;
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.ico")) {
                ico = s != null ? new Icon(s) : SystemIcons.Application;
            }
            _baseIcon = ico;
            _appIcon = ico;
            // Logo in the accent colour chosen in the app (saved by an earlier run).
            if (AccentIcon.LoadSaved()) {
                Icon app = null, small = null;
                try {
                    app = new Icon(AccentIcon.IcoPath); small = new Icon(AccentIcon.IcoPath, SystemInformation.SmallIconSize);
                    _appIcon = app; _baseIcon = small; DisposeIcon(ico); ico = small;
                } catch {
                    if (app != null) app.Dispose();
                    if (small != null) small.Dispose();
                    _appIcon = ico; _baseIcon = ico;
                }
            }
            ContextMenuStrip menu = new ContextMenuStrip();
            var titleItem = new ToolStripMenuItem("A80RT Configurator ${pkg.version}") { Enabled = false };
            _hkItem = new ToolStripMenuItem("") { Enabled = false };
            var hkItem = _hkItem;
            UpdateTrayHotkeys();
            var openItem = new ToolStripMenuItem("Mở cửa sổ cấu hình", null, (s, e) => OpenAppWindow(url));
            var soundItem = new ToolStripMenuItem("Tiếng báo khi bấm phím tắt") { Checked = _sound, CheckOnClick = true };
            soundItem.CheckedChanged += (s, e) => _sound = soundItem.Checked;
            var shortcutItem = new ToolStripMenuItem("Tạo lối tắt ngoài Desktop", null, (s, e) => CreateDesktopShortcut(true));
            var autoStartItem = new ToolStripMenuItem("Khởi động cùng Windows (chạy nền)") { Checked = AutoStartEnabled() };
            _autoStartItem = autoStartItem;
            autoStartItem.Click += (s, e) => {
                bool want = !autoStartItem.Checked;
                if (SetAutoStart(want)) autoStartItem.Checked = AutoStartEnabled();
                else _tray.ShowBalloonTip(2000, "A80RT Configurator", "Không ghi được cài đặt khởi động cùng Windows.", ToolTipIcon.Warning);
            };
            var exitItem = new ToolStripMenuItem("Thoát hoàn toàn", null, (s, e) => { NativeShell.ExitRequested(); Application.Exit(); });

            menu.Items.Add(titleItem);
            menu.Items.Add(hkItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(openItem);
            menu.Items.Add(soundItem);
            menu.Items.Add(shortcutItem);
            menu.Items.Add(autoStartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            _tray = new NotifyIcon {
                Icon = ico,
                Text = BaseTrayText,
                ContextMenuStrip = menu,
                Visible = true
            };
            _tray.DoubleClick += (s, e) => OpenAppWindow(url);
            // Timer chạy trên luồng giao diện: đổi icon khay an toàn, không cần Invoke.
            var batteryTimer = new System.Windows.Forms.Timer { Interval = 2000 };
            batteryTimer.Tick += (s, e) => RefreshBatteryTray();
            batteryTimer.Start();
        }

        // Accent colour from the app: redraw the logo for the window, taskbar button and tray.
        private static bool ApplyAccent(string hex) {
            if (string.Equals(hex, AccentIcon.Hex, StringComparison.OrdinalIgnoreCase)) return true;
            if (!AccentIcon.Prepare(hex)) return false;
            Icon app = null, small = null;
            try {
                app = new Icon(AccentIcon.IcoPath); small = new Icon(AccentIcon.IcoPath, SystemInformation.SmallIconSize);
                Icon oldApp = _appIcon, oldBase = _baseIcon;
                _appIcon = app;
                _baseIcon = small;
                if (_tray != null && _batteryShown < 0) _tray.Icon = small;
                NativeShell.SetIcon(app);
                // Replaced icons are no longer shown by the tray or the window: free their GDI handles.
                DisposeIcon(oldApp);
                if (!ReferenceEquals(oldBase, oldApp)) DisposeIcon(oldBase);
                return true;
            } catch {
                if (app != null && !ReferenceEquals(app, _appIcon)) app.Dispose();
                if (small != null && !ReferenceEquals(small, _baseIcon)) small.Dispose();
                return false;
            }
        }

        // Caller holds LockObj and has checked that cid is a live window. Ownership:
        //  - the owner may always update or clear (-1) its own reading;
        //  - a fresh reading from another window takes over only if it was read after the current
        //    one (a heartbeat or focus re-sending an older reading never takes over);
        //  - a stale "last known" value or a -1 from another window is ignored while the owner
        //    is still connected, so a second or disconnected window cannot wipe the battery;
        //  - with no live owner, any window may claim (value) or clear (-1).
        private static void UpdateBatteryLocked(string cid, int battery, bool stale, long at) {
            BatteryReport current = _batteryReport;
            bool ownerAlive = current.Owner != null && Listeners.ContainsKey(current.Owner);
            bool isOwner = current.Owner == cid;
            if (!isOwner && ownerAlive && !(battery >= 0 && !stale && at > current.At)) return;
            _batteryReport = battery < 0
                ? new BatteryReport(-1, false, DateTime.UtcNow.Ticks, null, 0)
                : new BatteryReport(battery, stale, DateTime.UtcNow.Ticks, cid, at);
        }

        private static BatteryReport CurrentBattery() {
            lock (LockObj) return _batteryReport;
        }

        private static void RefreshBatteryTray() {
            if (_tray == null) return;
            BatteryReport report = CurrentBattery();
            int b = report.Value;
            long ticks = report.Ticks;
            // Không có báo cáo mới trong 2 phút (đóng cửa sổ app, rút đầu thu): bỏ số pin cũ.
            if (b >= 0 && (ticks == 0 || DateTime.UtcNow.Ticks - ticks > TimeSpan.FromMinutes(2).Ticks)) b = -1;
            // Last known value while the keyboard sleeps: kept, drawn grey, no low-battery balloon.
            bool stale = b >= 0 && report.Stale;
            int shown = b < 0 ? -1 : b + (stale ? 1000 : 0);
            if (shown == _batteryShown) return;
            _batteryShown = shown;
            // Balloons only for a reading not seen before: a heartbeat, focus or stale-to-fresh
            // restatement of the same reading never warns twice.
            bool newReading = report.At > _batteryWarnedAt;
            if (newReading && !stale) _batteryWarnedAt = report.At;
            IntPtr old = _batteryHicon;
            if (b < 0) {
                _tray.Icon = _baseIcon;
                _tray.Text = BaseTrayText;
                _batteryHicon = IntPtr.Zero;
            } else {
                _batteryHicon = DrawBatteryIcon(b, stale);
                _tray.Icon = Icon.FromHandle(_batteryHicon);
                _tray.Text = stale ? "A80RT · Pin " + b + "% (lần cuối, phím đang ngủ)" : "A80RT Configurator · Pin " + b + "%";
                if (!stale && newReading) {
                    if (b <= 10 && _batteryWarned > 10) { _batteryWarned = 10; ShowLowBattery(b); }
                    else if (b <= 20 && _batteryWarned > 20) { _batteryWarned = 20; ShowLowBattery(b); }
                    if (b > 25) _batteryWarned = 101;
                }
            }
            if (old != IntPtr.Zero) DestroyIcon(old);
        }

        private static void DisposeIcon(Icon icon) {
            if (icon == null || ReferenceEquals(icon, SystemIcons.Application)) return;
            try { icon.Dispose(); } catch {}
        }

        private static void ShowLowBattery(int b) {
            try { _tray.ShowBalloonTip(4000, "A80RT · Pin yếu", "Pin bàn phím còn " + b + "%. Cắm sạc sớm để không mất kết nối khi đang chơi.", ToolTipIcon.Warning); } catch {}
        }

        // Icon khay 32x32: nền màu theo mức pin, số phần trăm ở giữa.
        private static IntPtr DrawBatteryIcon(int b, bool stale) {
            using (Bitmap bmp = new Bitmap(32, 32))
            using (Graphics g = Graphics.FromImage(bmp)) {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.Clear(Color.Transparent);
                Color fill = stale ? Color.FromArgb(104, 112, 120) : b <= 20 ? Color.FromArgb(229, 72, 77) : b <= 50 ? Color.FromArgb(240, 163, 94) : Color.FromArgb(70, 167, 88);
                using (SolidBrush brush = new SolidBrush(fill)) g.FillRectangle(brush, 0, 0, 32, 32);
                string text = b >= 100 ? "99" : b.ToString();
                using (Font font = new Font("Segoe UI", 15f, FontStyle.Bold, GraphicsUnit.Pixel))
                using (StringFormat format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                    g.DrawString(text, font, Brushes.White, new RectangleF(0, 1, 32, 32), format);
                return bmp.GetHicon();
            }
        }

        private static long ExtractJsonLong(string json, string key) {
            Match m = Regex.Match(json, "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*(\\\\d{1,15})");
            long value;
            return m.Success && long.TryParse(m.Groups[1].Value, out value) ? value : 0;
        }

        private static int ExtractJsonInt(string json, string key) {
            Match m = Regex.Match(json, "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*(-?\\\\d{1,4})");
            int value;
            return m.Success && int.TryParse(m.Groups[1].Value, out value) ? value : int.MinValue;
        }

        // Standalone window (WebView2 + native HID). Falls back to a browser app
        // window when WebView2 is unavailable or --browser was given.
        private static bool PortServesA80RT(int port) {
            try {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/hotkeys/config");
                request.Timeout = 1500;
                request.ReadWriteTimeout = 1500;
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    return reader.ReadToEnd().Contains("bindable");
            } catch { return false; }
        }

        private static void OpenAppWindow(string url, bool hidden = false) {
            NativeShell.InitFailed = failedUrl => {
                if (hidden) return;
                TrayHint("Không mở được cửa sổ riêng (" + NativeShell.LastError + "); dùng trình duyệt thay thế.");
                OpenBrowserWindow(failedUrl);
            };
            if (!_forceBrowser && NativeShell.Start(url, _appIcon, hidden)) return;
            if (hidden) return;
            if (!_forceBrowser && NativeShell.LastError != null) TrayHint("Không mở được cửa sổ riêng (" + NativeShell.LastError + "); dùng trình duyệt thay thế.");
            OpenBrowserWindow(url);
        }

        private static void OpenBrowserWindow(string url) {
            string[] candidates = new string[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe")
            };
            foreach (string browser in candidates) {
                if (File.Exists(browser)) {
                    try {
                        Process.Start(new ProcessStartInfo {
                            FileName = browser,
                            Arguments = "--app=" + url,
                            UseShellExecute = false
                        });
                        return;
                    } catch {}
                }
            }
            try { Process.Start(url); } catch {}
        }

        private static void LoadEmbeddedAssets() {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("assets.bin")) {
                if (s == null) return;
                using (BinaryReader br = new BinaryReader(s, Encoding.UTF8)) {
                    uint count = br.ReadUInt32();
                    for (uint i = 0; i < count; i++) {
                        ushort keyLen = br.ReadUInt16();
                        int rawLen = (int)br.ReadUInt32();
                        int compLen = (int)br.ReadUInt32();
                        string key = Encoding.UTF8.GetString(br.ReadBytes(keyLen));
                        byte[] comp = br.ReadBytes(compLen);
                        byte[] raw = new byte[rawLen];
                        using (MemoryStream ms = new MemoryStream(comp))
                        using (DeflateStream ds = new DeflateStream(ms, CompressionMode.Decompress)) {
                            int read = 0;
                            while (read < rawLen) {
                                int n = ds.Read(raw, read, rawLen - read);
                                if (n <= 0) break;
                                read += n;
                            }
                        }
                        Assets[key] = raw;
                    }
                }
            }
        }

        private static void Beep(string kind) {
            if (!_sound) return;
            ThreadPool.QueueUserWorkItem(_ => {
                try {
                    if (kind == "press") { Console.Beep(990, 70); }
                    else if (kind == "ok") { Console.Beep(880, 90); Console.Beep(1320, 140); }
                    else if (kind == "info") { Console.Beep(1100, 120); }
                    else if (kind == "error") { Console.Beep(330, 260); Console.Beep(260, 320); }
                } catch {}
            });
        }

        private static string PickTargetLocked() {
            string best = null;
            bool bestReady = false;
            long bestActive = -1;
            foreach (var kv in Listeners) {
                bool r = kv.Value.Ready;
                long a = kv.Value.Active;
                if (best == null || (r && !bestReady) || (r == bestReady && a > bestActive)) {
                    best = kv.Key; bestReady = r; bestActive = a;
                }
            }
            return best;
        }

        private static string Dispatch(string preset, string label) {
            string cid;
            string eventId = null;
            lock (LockObj) {
                cid = PickTargetLocked();
                if (cid != null) {
                    eventId = RunId + "-" + Interlocked.Increment(ref _eventSeq);
                    Pending[eventId] = cid;
                    Listeners[cid].Queue.Put("{\\"preset\\":\\"" + preset + "\\",\\"event\\":\\"" + eventId + "\\"}");
                }
            }
            if (cid == null) {
                Beep("error");
                if (_tray != null) {
                    try { _tray.ShowBalloonTip(2500, "A80RT · " + label, "Chưa có cửa sổ cấu hình nào đang mở. Bấm đúp icon khay hệ thống để mở.", ToolTipIcon.Warning); } catch {}
                }
                return null;
            }
            Beep("press");
            string capturedEvent = eventId;
            System.Threading.Timer timer = null;
            timer = new System.Threading.Timer(_ => {
                if (timer != null) timer.Dispose();
                bool expired = false;
                lock (LockObj) {
                    if (Pending.Remove(capturedEvent)) expired = true;
                }
                if (expired) Beep("error");
            }, null, 45000, Timeout.Infinite);
            return eventId;
        }

        private static void AcceptLoop(TcpListener server) {
            while (true) {
                try {
                    TcpClient client = server.AcceptTcpClient();
                    Thread t = new Thread(() => HandleConnection(client)) { IsBackground = true };
                    t.Start();
                } catch { break; }
            }
        }

        private static void HandleConnection(TcpClient tcp) {
            using (tcp)
            using (NetworkStream ns = tcp.GetStream()) {
                try {
                    string requestLine = ReadLine(ns);
                    if (string.IsNullOrEmpty(requestLine)) return;
                    string[] parts = requestLine.Split(' ');
                    if (parts.Length < 2) return;
                    string method = parts[0];
                    string rawUrl = parts[1];
                    string path = rawUrl;
                    string query = "";
                    int qIdx = rawUrl.IndexOf('?');
                    if (qIdx >= 0) {
                        path = rawUrl.Substring(0, qIdx);
                        query = rawUrl.Substring(qIdx + 1);
                    }

                    Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    string line;
                    while (!string.IsNullOrEmpty(line = ReadLine(ns))) {
                        int cIdx = line.IndexOf(':');
                        if (cIdx > 0) headers[line.Substring(0, cIdx).Trim()] = line.Substring(cIdx + 1).Trim();
                    }

                    if (method == "GET") {
                        if (path == "/hotkeys/config") {
                            WriteJson(ns, 200, OnUiThread(HotkeyConfigJson));
                            return;
                        }
                        if (path == "/hotkeys/events") {
                            HandleEvents(ns, query);
                            return;
                        }
                        ServeAsset(ns, path, false);
                        return;
                    }
                    if (method == "HEAD") {
                        ServeAsset(ns, path, true);
                        return;
                    }

                    if (method == "POST") {
                        int contentLen = 0;
                        string lenStr;
                        if (headers.TryGetValue("Content-Length", out lenStr)) int.TryParse(lenStr, out contentLen);
                        contentLen = Math.Min(Math.Max(contentLen, 0), 8192);
                        byte[] bodyBytes = new byte[contentLen];
                        int read = 0;
                        while (read < contentLen) {
                            int n = ns.Read(bodyBytes, read, contentLen - read);
                            if (n <= 0) break;
                            read += n;
                        }
                        string bodyText = Encoding.UTF8.GetString(bodyBytes, 0, read);

                        if (path != "/hotkeys/result" && path != "/hotkeys/state" && path != "/hotkeys/test-trigger" && path != "/hotkeys/bindings" && path != "/hotkeys/accent" && path != "/hotkeys/autostart") {
                            WriteJson(ns, 404, "{\\"error\\":\\"not found\\"}");
                            return;
                        }
                        string origin;
                        headers.TryGetValue("Origin", out origin);
                        if (origin != "http://localhost:" + _port && origin != "http://127.0.0.1:" + _port) {
                            WriteJson(ns, 403, "{\\"error\\":\\"origin\\"}");
                            return;
                        }
                        string trimmed = bodyText.Trim();
                        if (trimmed.Length > 0 && (!trimmed.StartsWith("{") || !trimmed.EndsWith("}"))) {
                            WriteJson(ns, 400, "{\\"error\\":\\"json\\"}");
                            return;
                        }

                        if (path == "/hotkeys/test-trigger") {
                            if (!_testTrigger) { WriteJson(ns, 404, "{\\"error\\":\\"not found\\"}"); return; }
                            string preset = ExtractJsonString(trimmed, "preset");
                            string label = OnUiThread(() => {
                                foreach (HotkeyBinding b in _hotkeyWin.Bindings) if (b.Preset == preset) return b.Label;
                                return null;
                            });
                            if (label == null) { WriteJson(ns, 400, "{\\"error\\":\\"preset\\"}"); return; }
                            string evId = Dispatch(preset, label);
                            int count;
                            lock (LockObj) count = Listeners.Count;
                            string evJson = evId == null ? "null" : ("\\"" + evId + "\\"");
                            WriteJson(ns, 200, "{\\"listeners\\":" + count + ",\\"event\\":" + evJson + "}");
                            return;
                        }

                        if (path == "/hotkeys/bindings") {
                            List<HotkeyBinding> next;
                            try { next = ParseBindings(trimmed); } catch { next = null; }
                            if (next == null) { WriteJson(ns, 400, "{\\"error\\":\\"bindings\\"}"); return; }
                            WriteJson(ns, 200, OnUiThread(() => { _hotkeyWin.Apply(next); UpdateTrayHotkeys(); return HotkeyConfigJson(); }));
                            return;
                        }

                        if (path == "/hotkeys/autostart") {
                            bool want = ExtractJsonBool(trimmed, "enabled");
                            string result = OnUiThread(() => {
                                bool ok = SetAutoStart(want);
                                bool now = AutoStartEnabled();
                                if (_autoStartItem != null) _autoStartItem.Checked = now;
                                return "{\\"ok\\":" + (ok ? "true" : "false") + ",\\"autostart\\":" + (now ? "true" : "false") + "}";
                            });
                            WriteJson(ns, 200, result);
                            return;
                        }

                        if (path == "/hotkeys/accent") {
                            string accent = ExtractJsonString(trimmed, "accent");
                            string hex = accent != null && accent.Length == 7 && accent[0] == '#' ? accent.Substring(1) : null;
                            if (!AccentIcon.IsHex(hex)) { WriteJson(ns, 400, "{\\"error\\":\\"accent\\"}"); return; }
                            WriteJson(ns, 200, OnUiThread(() => ApplyAccent(hex) ? "{\\"native\\":true}" : "{\\"native\\":false}"));
                            return;
                        }

                        if (path == "/hotkeys/state") {
                            int battery = ExtractJsonInt(trimmed, "battery");
                            bool batteryStale = ExtractJsonBool(trimmed, "batteryStale");
                            // seq: per-window counter, so a delayed older POST cannot undo a newer one.
                            // batteryAt: when the keyboard was read (older windows omit it: use now).
                            long seq = ExtractJsonLong(trimmed, "seq");
                            long batteryAt = ExtractJsonLong(trimmed, "batteryAt");
                            if (batteryAt <= 0) batteryAt = (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000;
                            string cid = ExtractJsonString(trimmed, "client");
                            bool ready = ExtractJsonBool(trimmed, "ready");
                            bool active = ExtractJsonBool(trimmed, "active");
                            lock (LockObj) {
                                ClientState cs;
                                if (cid == null || !Listeners.TryGetValue(cid, out cs)) {
                                    // Unknown windows (no live event stream) never touch the tray battery.
                                    WriteJson(ns, 200, "{\\"known\\":false}");
                                    return;
                                }
                                if (seq > 0) {
                                    if (seq <= cs.Seq) { WriteJson(ns, 200, "{\\"known\\":true,\\"ignored\\":true}"); return; }
                                    cs.Seq = seq;
                                }
                                cs.Ready = ready;
                                if (active) cs.Active = Interlocked.Increment(ref _activitySeq);
                                if (battery >= -1 && battery <= 100) UpdateBatteryLocked(cid, battery, batteryStale, batteryAt);
                            }
                            WriteJson(ns, 200, "{\\"known\\":true}");
                            return;
                        }

                        // /hotkeys/result
                        string rClient = ExtractJsonString(trimmed, "client");
                        string rEvent = ExtractJsonString(trimmed, "event");
                        bool accepted = false;
                        lock (LockObj) {
                            string owner;
                            if (rEvent != null && rClient != null && Pending.TryGetValue(rEvent, out owner) && owner == rClient) {
                                Pending.Remove(rEvent);
                                accepted = true;
                            }
                        }
                        if (!accepted) {
                            WriteJson(ns, 200, "{\\"ok\\":false,\\"ignored\\":true}");
                            return;
                        }
                        string status = ExtractJsonString(trimmed, "status") ?? "";
                        if (status == "verified" || status == "already") Beep("ok");
                        else if (status == "staged") Beep("info");
                        else Beep("error");
                        // WebView2 blocks web notifications, so the result of a global hotkey is shown
                        // here as a tray balloon (visible over games). Only answers to a pending event get here.
                        string rMessage = ExtractJsonString(trimmed, "message");
                        string rLabel = ExtractJsonString(trimmed, "label") ?? "";
                        if (_tray != null && !string.IsNullOrEmpty(rMessage)) {
                            if (rMessage.Length > 250) rMessage = rMessage.Substring(0, 250);
                            if (rLabel.Length > 40) rLabel = rLabel.Substring(0, 40);
                            ToolTipIcon rIcon = status == "verified" || status == "already" || status == "staged" ? ToolTipIcon.Info : ToolTipIcon.Warning;
                            try { _tray.ShowBalloonTip(2500, rLabel.Length > 0 ? "A80RT · " + rLabel : "A80RT", rMessage, rIcon); } catch {}
                        }
                        WriteJson(ns, 200, "{\\"ok\\":true}");
                        return;
                    }
                } catch {}
            }
        }

        // Caller holds LockObj. Drops expired marks, then the oldest beyond the limit.
        private static void PruneDepartedSeqsLocked() {
            long now = DateTime.UtcNow.Ticks;
            List<string> expired = new List<string>();
            foreach (var kv in DepartedSeqs) if (now - kv.Value.Ticks > DepartedSeqTtlTicks) expired.Add(kv.Key);
            foreach (string k in expired) DepartedSeqs.Remove(k);
            while (DepartedSeqs.Count > DepartedSeqLimit) {
                string oldest = null; long oldestTicks = long.MaxValue;
                foreach (var kv in DepartedSeqs) if (kv.Value.Ticks < oldestTicks) { oldest = kv.Key; oldestTicks = kv.Value.Ticks; }
                DepartedSeqs.Remove(oldest);
            }
        }

        private static void HandleEvents(NetworkStream ns, string query) {
            string cid = "";
            foreach (string part in query.Split('&')) {
                if (part.StartsWith("client=")) {
                    cid = Uri.UnescapeDataString(part.Substring(7));
                    break;
                }
            }
            if (!ClientRe.IsMatch(cid)) cid = Guid.NewGuid().ToString("N").Substring(0, 16);

            ClientState state = new ClientState { Ready = false, Active = Interlocked.Increment(ref _activitySeq) };
            lock (LockObj) {
                ClientState old;
                if (Listeners.TryGetValue(cid, out old)) {
                    state.Ready = old.Ready;
                    state.Seq = old.Seq;
                    old.Queue.Put(null);
                }
                PruneDepartedSeqsLocked();
                SeqMark departed;
                if (DepartedSeqs.TryGetValue(cid, out departed)) {
                    if (departed.Seq > state.Seq) state.Seq = departed.Seq;
                    DepartedSeqs.Remove(cid);
                }
                Listeners[cid] = state;
            }
            try {
                byte[] hdr = Encoding.UTF8.GetBytes("HTTP/1.1 200 OK\\r\\nContent-Type: text/event-stream; charset=utf-8\\r\\nCache-Control: no-cache\\r\\nConnection: keep-alive\\r\\n\\r\\n: connected\\n\\n");
                ns.Write(hdr, 0, hdr.Length);
                ns.Flush();
                while (true) {
                    string data;
                    if (state.Queue.TryTake(15000, out data)) {
                        if (data == null) break;
                        byte[] msg = Encoding.UTF8.GetBytes("data: " + data + "\\n\\n");
                        ns.Write(msg, 0, msg.Length);
                    } else {
                        byte[] ping = Encoding.UTF8.GetBytes(": ping\\n\\n");
                        ns.Write(ping, 0, ping.Length);
                    }
                    ns.Flush();
                }
            } catch {}
            finally {
                bool hadPending = false;
                lock (LockObj) {
                    ClientState cur;
                    if (Listeners.TryGetValue(cid, out cur) && ReferenceEquals(cur, state)) {
                        Listeners.Remove(cid);
                        if (state.Seq > 0) {
                            DepartedSeqs[cid] = new SeqMark { Seq = state.Seq, Ticks = DateTime.UtcNow.Ticks };
                            PruneDepartedSeqsLocked();
                        }
                        // The owning window left: keep its last value (the 2-minute expiry still applies)
                        // but let any other window claim or clear the battery.
                        if (_batteryReport.Owner == cid) _batteryReport = new BatteryReport(_batteryReport.Value, _batteryReport.Stale, _batteryReport.Ticks, null, _batteryReport.At);
                        List<string> toRemove = new List<string>();
                        foreach (var kv in Pending) if (kv.Value == cid) toRemove.Add(kv.Key);
                        foreach (string k in toRemove) { Pending.Remove(k); hadPending = true; }
                    }
                }
                if (hadPending) Beep("error");
            }
        }

        private static void ServeAsset(NetworkStream ns, string path, bool headOnly) {
            if (path == "/") path = "/index.html";
            byte[] data;
            if (!Assets.TryGetValue(path, out data)) {
                WriteJson(ns, 404, "{\\"error\\":\\"not found\\"}");
                return;
            }
            string mime = "application/octet-stream";
            if (path.EndsWith(".html")) mime = "text/html; charset=utf-8";
            else if (path.EndsWith(".js")) mime = "text/javascript; charset=utf-8";
            else if (path.EndsWith(".css")) mime = "text/css; charset=utf-8";
            else if (path.EndsWith(".json")) mime = "application/json; charset=utf-8";
            else if (path.EndsWith(".png")) mime = "image/png";
            else if (path.EndsWith(".svg")) mime = "image/svg+xml";

            string hdr = "HTTP/1.1 200 OK\\r\\nContent-Type: " + mime + "\\r\\nCache-Control: no-cache\\r\\nContent-Length: " + data.Length + "\\r\\nConnection: close\\r\\n\\r\\n";
            byte[] hdrBytes = Encoding.UTF8.GetBytes(hdr);
            ns.Write(hdrBytes, 0, hdrBytes.Length);
            if (!headOnly) ns.Write(data, 0, data.Length);
            ns.Flush();
        }

        private static void WriteJson(NetworkStream ns, int status, string json) {
            string reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 403 ? "Forbidden" : "Not Found";
            byte[] body = Encoding.UTF8.GetBytes(json);
            string hdr = "HTTP/1.1 " + status + " " + reason + "\\r\\nContent-Type: application/json; charset=utf-8\\r\\nCache-Control: no-cache\\r\\nContent-Length: " + body.Length + "\\r\\nConnection: close\\r\\n\\r\\n";
            byte[] hdrBytes = Encoding.UTF8.GetBytes(hdr);
            ns.Write(hdrBytes, 0, hdrBytes.Length);
            ns.Write(body, 0, body.Length);
            ns.Flush();
        }

        private static string ReadLine(NetworkStream ns) {
            List<byte> bytes = new List<byte>();
            while (bytes.Count < 8192) {
                int b = ns.ReadByte();
                if (b < 0) break;
                if (b == '\\n') break;
                if (b != '\\r') bytes.Add((byte)b);
            }
            return Encoding.UTF8.GetString(bytes.ToArray());
        }

        private static string ExtractJsonString(string json, string key) {
            Match m = Regex.Match(json, "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*\\"((?:\\\\\\\\.|[^\\"\\\\\\\\])*)\\"");
            return m.Success ? Regex.Unescape(m.Groups[1].Value) : null;
        }

        private static bool ExtractJsonBool(string json, string key) {
            Match m = Regex.Match(json, "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*(true|false)");
            return m.Success && m.Groups[1].Value == "true";
        }
    }
}
`;

fs.writeFileSync(csPath, csSource, 'utf8');

const cscCandidates = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];
const csc = cscCandidates.find(p => fs.existsSync(p));
if (!csc) throw new Error('csc.exe (.NET Framework 4) not found');

const res = spawnSync(csc, [
  '/nologo',
  '/optimize+',
  '/target:winexe',
  `/out:${exePath}`,
  `/win32icon:${icoPath}`,
  `/resource:${bundlePath},assets.bin`,
  `/resource:${icoPath},app.ico`,
  `/resource:${path.join(nativeDir, 'hid-shim.js')},hid-shim.js`,
  `/resource:${path.join(webview2Dir, 'Microsoft.Web.WebView2.Core.dll')},Microsoft.Web.WebView2.Core.dll`,
  `/resource:${path.join(webview2Dir, 'Microsoft.Web.WebView2.WinForms.dll')},Microsoft.Web.WebView2.WinForms.dll`,
  `/resource:${path.join(webview2Dir, 'WebView2Loader.x64.dll')},WebView2Loader.x64.dll`,
  `/resource:${path.join(webview2Dir, 'WebView2Loader.x86.dll')},WebView2Loader.x86.dll`,
  `/reference:${path.join(webview2Dir, 'Microsoft.Web.WebView2.Core.dll')}`,
  `/reference:${path.join(webview2Dir, 'Microsoft.Web.WebView2.WinForms.dll')}`,
  '/reference:System.Web.Extensions.dll',
  '/reference:System.dll',
  '/reference:System.Core.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll',
  csPath,
  path.join(nativeDir, 'NativeShell.cs'),
], {encoding: 'utf8'});

fs.rmSync(buildDir, {recursive: true, force: true});

if (res.status !== 0) {
  console.error(res.stdout, res.stderr);
  process.exit(res.status || 1);
}

const sizeKB = (fs.statSync(exePath).size / 1024).toFixed(1);
console.log(`Built ${exePath} (${sizeKB} KB, ${count} embedded web assets)`);
