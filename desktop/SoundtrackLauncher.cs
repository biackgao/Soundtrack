using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("声轨")]
[assembly: AssemblyProduct("声轨")]
[assembly: AssemblyDescription("声轨桌面播放器")]
[assembly: AssemblyVersion("1.6.0.0")]

internal static partial class SoundtrackLauncher
{
    private const int DefaultPort = 8765;
    private const string PlayerUrl = "http://127.0.0.1:8765/";

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool firstInstance;
        using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\SoundtrackDesktopActivate"))
        using (var mutex = new Mutex(true, @"Local\SoundtrackLauncher-8765", out firstInstance))
        {
            try
            {
                if (!firstInstance)
                {
                    activate.Set();
                    return;
                }

                int backendPort;
                using (var player = EnsurePlayer(ResolvePreferredPort(args), out backendPort))
                {
                    try
                    {
                        RunWindow(activate, backendPort);
                    }
                    finally
                    {
                        StopPlayerProcess(player);
                    }
                }
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "声轨", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                if (firstInstance)
                    mutex.ReleaseMutex();
            }
        }
    }

    private static int ResolvePreferredPort(string[] args)
    {
        int parsed;
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    if (int.TryParse(args[i + 1], out parsed) && parsed >= 1 && parsed <= 65535)
                        return parsed;
                }
            }
        }
        var envPort = Environment.GetEnvironmentVariable("SOUNDTRACK_PORT");
        if (!string.IsNullOrWhiteSpace(envPort) && int.TryParse(envPort.Trim(), out parsed) && parsed >= 1 && parsed <= 65535)
            return parsed;
        return DefaultPort;
    }

    private static bool IsPortAvailable(int port)
    {
        try
        {
            var listeners = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners();
            for (int i = 0; i < listeners.Length; i++)
            {
                if (listeners[i].Port == port &&
                    (IPAddress.Loopback.Equals(listeners[i].Address) || IPAddress.Any.Equals(listeners[i].Address)))
                    return false;
            }
        }
        catch (NetworkInformationException) { }

        TcpListener probe = null;
        try
        {
            probe = new TcpListener(IPAddress.Loopback, port);
            probe.Server.ExclusiveAddressUse = true;
            probe.Start();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
        finally
        {
            if (probe != null)
                probe.Stop();
        }
    }

    private static int FindFreeLoopbackPort()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        try
        {
            probe.Start();
            return ((IPEndPoint)probe.LocalEndpoint).Port;
        }
        finally
        {
            probe.Stop();
        }
    }

    private static Process EnsurePlayer(int preferredPort, out int backendPort)
    {
        if (PlayerIsReady(preferredPort))
        {
            backendPort = preferredPort;
            return null;
        }

        bool triedPreferred = IsPortAvailable(preferredPort);
        backendPort = triedPreferred ? preferredPort : FindFreeLoopbackPort();
        Process player = StartPlayer(backendPort);
        if (WaitForPlayer(player, backendPort))
            return player;

        StopPlayerProcess(player);
        player.Dispose();

        if (triedPreferred)
        {
            backendPort = FindFreeLoopbackPort();
            player = StartPlayer(backendPort);
            if (WaitForPlayer(player, backendPort))
                return player;

            StopPlayerProcess(player);
            player.Dispose();
        }

        throw new InvalidOperationException("声轨未能启动。请检查本机端口（已尝试 " + backendPort + "），或用原来的启动脚本查看启动信息。");
    }

    private static void StopPlayerProcess(Process player)
    {
        if (player == null)
            return;
        try
        {
            if (!player.HasExited)
            {
                player.StandardInput.Close();
                player.WaitForExit(3000);
            }
        }
        catch (InvalidOperationException) { }
        catch (IOException) { }
    }

    private static string ResolvePortableDataDir(string directory)
    {
        var overrideDir = Environment.GetEnvironmentVariable("SOUNDTRACK_DATA_DIR");
        if (!string.IsNullOrWhiteSpace(overrideDir))
        {
            var trimmed = overrideDir.Trim();
            var normalized = trimmed.Replace('/', '\\');
            if (Path.IsPathRooted(trimmed) && !normalized.StartsWith("\\\\", StringComparison.Ordinal))
            {
                try
                {
                    var full = Path.GetFullPath(trimmed);
                    if (!full.StartsWith("\\\\", StringComparison.Ordinal))
                        return full;
                }
                catch (ArgumentException) { }
                catch (NotSupportedException) { }
                catch (PathTooLongException) { }
            }
        }
        var flagPath = Path.Combine(directory, "portable-data.flag");
        var dataDir = Path.Combine(directory, "data");
        if (File.Exists(flagPath) || Directory.Exists(dataDir))
            return Path.GetFullPath(dataDir);
        return null;
    }

    private static Process StartPlayer(int port)
    {
        var directory = AppDomain.CurrentDomain.BaseDirectory;
        var bundledPython = Path.Combine(directory, "runtime", "python.exe");
        var bundled = File.Exists(bundledPython);
        var python = bundled ? bundledPython : Path.Combine(directory, ".venv", "Scripts", "python.exe");
        var script = Path.Combine(directory, "soundtrack_launcher.py");
        if (!File.Exists(python) || !File.Exists(script))
            throw new FileNotFoundException("找不到播放器文件。请在声轨的安装目录中运行，或重新安装声轨。");

        var start = new ProcessStartInfo(python, "\"" + script + "\" --no-browser --exit-on-stdin-close --port " + port)
        {
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        var portableDataDir = ResolvePortableDataDir(directory);
        if (!string.IsNullOrWhiteSpace(portableDataDir))
        {
            start.EnvironmentVariables["SOUNDTRACK_DATA_DIR"] = portableDataDir;
        }
        else if (bundled && string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SOUNDTRACK_DOWNLOAD_DIR")))
        {
            start.EnvironmentVariables["SOUNDTRACK_DOWNLOAD_DIR"] = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "声轨");
        }
        var player = Process.Start(start);
        player.BeginOutputReadLine();
        player.BeginErrorReadLine();
        return player;
    }

    private static bool WaitForPlayer(Process player, int port)
    {
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < TimeSpan.FromSeconds(25))
        {
            if (PlayerIsReady(port))
                return true;
            if (player.HasExited)
                return false;
            Thread.Sleep(200);
        }
        return false;
    }

    private static bool PlayerIsReady(int port)
    {
        var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/sources");
        request.Proxy = null;
        request.Timeout = 650;
        request.ReadWriteTimeout = 650;
        request.AllowAutoRedirect = false;
        try
        {
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
            {
                var catalog = reader.ReadToEnd();
                return catalog.Contains("\"MiguMusicClient\"") && catalog.Contains("\"NeteaseMusicClient\"");
            }
        }
        catch (WebException error)
        {
            if (error.Response != null)
                error.Response.Close();
            return false;
        }
    }

    private static void RunWindow(EventWaitHandle activate, int backendPort)
    {
        using (var window = new PlayerWindow(backendPort))
        {
            var handle = window.Handle;
            var registration = ThreadPool.RegisterWaitForSingleObject(activate, (state, timedOut) =>
            {
                try { window.BeginInvoke(new Action(window.Present)); }
                catch (InvalidOperationException) { } // The window may have just closed.
            }, null, Timeout.Infinite, false);
            try { Application.Run(window); }
            finally { registration.Unregister(null); }
        }
    }

    private sealed class PlayerWindow : Form
    {
        private const int CalculateClientArea = 0x0083;
        private const int HotKeyMessage = 0x0312;
        private const uint NoHotKeyRepeat = 0x4000;
        private static readonly uint[] MediaKeys = { 0xB3, 0xB1, 0xB0 };
        private static readonly string[] MediaActions = { "transport-toggle", "transport-previous", "transport-next" };

        private enum WindowAttribute
        {
            ImmersiveDarkMode = 20,
            BorderColor = 34,
            CornerPreference = 33
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, WindowAttribute attribute, ref int value, int size);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsZoomed(IntPtr window);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool UnregisterHotKey(IntPtr window, int id);

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowRect
        {
            public int Left, Top, Right, Bottom;
        }

        private readonly int backendPort;
        private readonly WebView2 view;
        private readonly NotifyIcon trayIcon;
        private readonly ContextMenuStrip trayMenu;
        private readonly ToolStripMenuItem trayPlay;
        private readonly ToolStripMenuItem trayPrevious;
        private readonly ToolStripMenuItem trayNext;
        private readonly ToolStripMenuItem trayUnlock;
        private readonly ToolStripMenuItem trayReset;
        private bool exiting;
        private bool mediaKeysEnabled;
        private CoreWebView2Environment playerEnvironment;
        private DesktopLyricsWindow desktopLyrics;
        private readonly JavaScriptSerializer lyricsSerializer = new JavaScriptSerializer { MaxJsonLength = 1000000 };

        public PlayerWindow(int backendPort)
        {
            this.backendPort = backendPort;
            Text = "声轨";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            FormBorderStyle = FormBorderStyle.None;
            ClientSize = new Size(1200, 750);
            MinimumSize = new Size(760, 520);
            BackColor = Color.FromArgb(20, 18, 27);
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
            Controls.Add(view);

            trayMenu = new ContextMenuStrip();
            trayMenu.Items.Add("打开声轨", null, (sender, args) => Present());
            trayMenu.Items.Add(new ToolStripSeparator());
            trayPlay = AddTrayTransport("播放", "transport-toggle");
            trayPrevious = AddTrayTransport("上一首", "transport-previous");
            trayNext = AddTrayTransport("下一首", "transport-next");
            trayMenu.Items.Add(new ToolStripSeparator());
            trayUnlock = new ToolStripMenuItem("解锁桌面歌词", null, (sender, args) => UnlockDesktopLyrics()) { Enabled = false };
            trayReset = new ToolStripMenuItem("重置歌词位置", null, (sender, args) => ResetDesktopLyrics()) { Enabled = false };
            trayMenu.Items.Add(trayUnlock);
            trayMenu.Items.Add(trayReset);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("退出声轨", null, (sender, args) => ExitPlayer());
            trayIcon = new NotifyIcon { Icon = Icon, Text = Text, ContextMenuStrip = trayMenu, Visible = true };
            trayIcon.MouseClick += (sender, args) =>
            {
                if (args.Button == MouseButtons.Left) Present();
            };
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged += DisplaySettingsChanged;
            Microsoft.Win32.SystemEvents.UserPreferenceChanged += WorkingAreaChanged;
        }

        protected override CreateParams CreateParams
        {
            get
            {
                const int resizableWindow = 0x000F0000; // Resize frame, system menu, minimize and maximize.
                var parameters = base.CreateParams;
                parameters.Style |= resizableWindow;
                return parameters;
            }
        }

        protected override void OnHandleCreated(EventArgs args)
        {
            base.OnHandleCreated(args);

            int darkMode = 1;
            int roundCorners = 2;
            int border = ColorTranslator.ToWin32(Color.FromArgb(45, 39, 64));
            DwmSetWindowAttribute(Handle, WindowAttribute.ImmersiveDarkMode, ref darkMode, sizeof(int));
            DwmSetWindowAttribute(Handle, WindowAttribute.CornerPreference, ref roundCorners, sizeof(int));
            DwmSetWindowAttribute(Handle, WindowAttribute.BorderColor, ref border, sizeof(int));
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == HotKeyMessage)
            {
                int index = message.WParam.ToInt32() - 1;
                if (index >= 0 && index < MediaActions.Length)
                {
                    SendTransportAction(MediaActions[index]);
                    return;
                }
            }
            if (message.Msg != CalculateClientArea || message.WParam == IntPtr.Zero || IsZoomed(message.HWnd))
            {
                base.WndProc(ref message);
                return;
            }

            // Keep Windows' sizing frame on the sides and bottom while the app draws the top edge.
            var outer = (WindowRect)Marshal.PtrToStructure(message.LParam, typeof(WindowRect));
            base.WndProc(ref message);
            var client = (WindowRect)Marshal.PtrToStructure(message.LParam, typeof(WindowRect));
            client.Top = Math.Min(client.Top, outer.Top + 1);
            Marshal.StructureToPtr(client, message.LParam, false);
            message.Result = IntPtr.Zero;
        }

        protected override async void OnShown(EventArgs args)
        {
            base.OnShown(args);
            try
            {
                var customProfile = Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER");
                string profile;
                if (!string.IsNullOrWhiteSpace(customProfile))
                {
                    profile = customProfile;
                }
                else
                {
                    var portableDataDir = ResolvePortableDataDir(AppDomain.CurrentDomain.BaseDirectory);
                    profile = !string.IsNullOrWhiteSpace(portableDataDir)
                        ? Path.Combine(portableDataDir, "WebView2")
                        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                            "Soundtrack", "WebView2");
                }
                CoreWebView2EnvironmentOptions options = null;
                if (backendPort != DefaultPort)
                {
                    options = new CoreWebView2EnvironmentOptions(
                        "--proxy-server=\"http=127.0.0.1:" + backendPort + "\" --proxy-bypass-list=\"<-loopback>\"");
                }
                playerEnvironment = await CoreWebView2Environment.CreateAsync(null, profile, options);
                if (IsDisposed)
                    return;
                await view.EnsureCoreWebView2Async(playerEnvironment);
                if (IsDisposed)
                    return;

                view.CoreWebView2.Settings.AreDevToolsEnabled = false;
                view.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
                view.CoreWebView2.WebMessageReceived += HandleWindowAction;
                view.CoreWebView2.NavigationCompleted += (sender, navigation) =>
                {
                    if (navigation.IsSuccess)
                    {
                        SendWindowState();
                        SendLyricsWindowState();
                        SendHostInfo();
                    }
                };
                view.CoreWebView2.NavigationStarting += (sender, navigation) =>
                {
                    Uri target;
                    navigation.Cancel = !Uri.TryCreate(navigation.Uri, UriKind.Absolute, out target)
                        || target.Scheme != Uri.UriSchemeHttp || target.Host != "127.0.0.1" || target.Port != 8765;
                };
                view.CoreWebView2.NewWindowRequested += (sender, request) => request.Handled = true;
                view.CoreWebView2.Navigate(PlayerUrl);
            }
            catch (Exception error)
            {
                if (IsDisposed)
                    return;
                MessageBox.Show(this, "无法加载播放器窗口。\r\n" + error.Message,
                    "声轨", MessageBoxButtons.OK, MessageBoxIcon.Error);
                ExitPlayer();
            }
        }

        protected override void OnResize(EventArgs args)
        {
            base.OnResize(args);
            SendWindowState();
        }

        private void SendWindowState()
        {
            var browser = view == null ? null : view.CoreWebView2;
            if (browser != null && browser.Source == PlayerUrl)
                browser.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "maximized" : "restored");
        }

        private ToolStripMenuItem AddTrayTransport(string label, string action)
        {
            var item = new ToolStripMenuItem(label) { Enabled = false };
            item.Click += (sender, args) => SendTransportAction(action);
            trayMenu.Items.Add(item);
            return item;
        }

        private void SendTransportAction(string action)
        {
            var browser = view == null ? null : view.CoreWebView2;
            if (browser != null && browser.Source == PlayerUrl) browser.PostWebMessageAsString(action);
        }

        private void SetMediaKeys(bool enabled)
        {
            if (mediaKeysEnabled == enabled || !IsHandleCreated) return;
            for (int index = 0; index < MediaKeys.Length; index++)
            {
                if (enabled) RegisterHotKey(Handle, index + 1, NoHotKeyRepeat, MediaKeys[index]);
                else UnregisterHotKey(Handle, index + 1);
            }
            mediaKeysEnabled = enabled;
        }

        private void UpdateTransport(bool enabled, bool playing, bool trackLoaded)
        {
            trayPlay.Text = playing ? "暂停" : "播放";
            trayPlay.Enabled = enabled;
            trayPrevious.Enabled = trayNext.Enabled = trackLoaded;
            SetMediaKeys(trackLoaded);
        }

        private void HandleWindowAction(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            if (args.Source != PlayerUrl)
                return;

            switch (args.WebMessageAsJson)
            {
                case "\"quark-login-open\"":
                    try
                    {
                        Process.Start(new ProcessStartInfo("https://pan.quark.cn/") { UseShellExecute = true });
                    }
                    catch (Exception)
                    {
                        MessageBox.Show(this, "无法打开默认浏览器，请手动访问 https://pan.quark.cn/", "夸克网盘");
                    }
                    break;
                case "\"minimize\"":
                    WindowState = FormWindowState.Minimized;
                    break;
                case "\"maximize\"":
                    WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                    break;
                case "\"close\"":
                    Hide();
                    break;
                case "\"transport-idle\"":
                    UpdateTransport(false, false, false);
                    break;
                case "\"transport-ready\"":
                    UpdateTransport(true, false, false);
                    break;
                case "\"transport-paused\"":
                    UpdateTransport(true, false, true);
                    break;
                case "\"transport-playing\"":
                    UpdateTransport(true, true, true);
                    break;
                case "\"app-version-query\"":
                    SendHostInfo();
                    break;
                case "\"desktop-lyrics-unlock\"":
                    UnlockDesktopLyrics();
                    break;
                case "\"desktop-lyrics-reset\"":
                    ResetDesktopLyrics();
                    break;
                case "\"desktop-lyrics-toggle\"":
                    ToggleDesktopLyrics();
                    break;
                case "\"desktop-lyrics-lock-toggle\"":
                    if (desktopLyrics != null && desktopLyrics.Visible) desktopLyrics.ToggleLock();
                    break;
                default:
                    if (desktopLyrics != null && desktopLyrics.Visible)
                        ForwardLyrics(args.WebMessageAsJson);
                    break;
            }
        }

        private void SendHostInfo()
        {
            if (IsDisposed || view.CoreWebView2 == null) return;
            view.CoreWebView2.PostWebMessageAsJson(lyricsSerializer.Serialize(new
            {
                kind = "host-info",
                shellVersion = Assembly.GetExecutingAssembly().GetName().Version.ToString(),
                backendPort = this.backendPort,
                proxied = backendPort != DefaultPort
            }));
        }

        private void WorkingAreaChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs args)
        {
            if (args.Category == Microsoft.Win32.UserPreferenceCategory.Desktop ||
                args.Category == Microsoft.Win32.UserPreferenceCategory.General)
                DisplaySettingsChanged(sender, args);
        }

        private void DisplaySettingsChanged(object sender, EventArgs args)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke(new Action(delegate
                {
                    if (!IsDisposed && desktopLyrics != null && !desktopLyrics.IsDisposed)
                        desktopLyrics.EnsureOnScreen(Screen.FromControl(this).WorkingArea);
                }));
            }
            catch (InvalidOperationException) { } // Window closed while the notification was queued.
        }

        private void UnlockDesktopLyrics()
        {
            if (desktopLyrics != null && desktopLyrics.Visible && desktopLyrics.Locked)
                desktopLyrics.ToggleLock();
        }

        private void ResetDesktopLyrics()
        {
            if (desktopLyrics != null && desktopLyrics.Visible)
                desktopLyrics.ResetPlacement(Screen.FromControl(this).WorkingArea);
        }

        private void ToggleDesktopLyrics()
        {
            if (desktopLyrics != null && desktopLyrics.Visible)
            {
                desktopLyrics.Hide();
                SendLyricsWindowState();
                return;
            }
            if (desktopLyrics == null || desktopLyrics.IsDisposed)
            {
                desktopLyrics = new DesktopLyricsWindow(playerEnvironment.UserDataFolder, Screen.FromControl(this).WorkingArea);
                desktopLyrics.HiddenByUser += (sender, args) => SendLyricsWindowState();
                desktopLyrics.LockChanged += (sender, args) => SendLyricsWindowState();
            }
            desktopLyrics.EnsureOnScreen(Screen.FromControl(this).WorkingArea);
            desktopLyrics.Show();
            SendLyricsWindowState();
        }

        private void SendLyricsWindowState()
        {
            if (IsDisposed) return;
            bool visible = desktopLyrics != null && desktopLyrics.Visible;
            trayUnlock.Enabled = visible && desktopLyrics.Locked;
            trayReset.Enabled = visible;
            if (view.CoreWebView2 == null) return;
            view.CoreWebView2.PostWebMessageAsString(visible ? "desktop-lyrics-open" : "desktop-lyrics-closed");
            if (visible) view.CoreWebView2.PostWebMessageAsString(desktopLyrics.Locked ? "desktop-lyrics-locked" : "desktop-lyrics-unlocked");
        }

        private void ForwardLyrics(string json)
        {
            if (json.Length > lyricsSerializer.MaxJsonLength || !json.StartsWith("{", StringComparison.Ordinal))
                return;
            try
            {
                var payload = lyricsSerializer.Deserialize<DesktopLyricsUpdate>(json);
                if (payload != null && payload.Kind == "desktop-lyrics") desktopLyrics.UpdateLyrics(payload);
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }

        protected override void OnFormClosing(FormClosingEventArgs args)
        {
            if (!exiting && args.CloseReason == CloseReason.UserClosing)
            {
                args.Cancel = true;
                Hide();
            }
            base.OnFormClosing(args);
        }

        protected override void OnFormClosed(FormClosedEventArgs args)
        {
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= DisplaySettingsChanged;
            Microsoft.Win32.SystemEvents.UserPreferenceChanged -= WorkingAreaChanged;
            SetMediaKeys(false);
            trayIcon.Dispose();
            trayMenu.Dispose();
            if (desktopLyrics != null)
            {
                desktopLyrics.SavePlacement();
                desktopLyrics.Dispose();
            }
            base.OnFormClosed(args);
        }

        private void ExitPlayer()
        {
            exiting = true;
            Close();
        }

        public void Present()
        {
            if (!Visible)
                Show();
            if (WindowState == FormWindowState.Minimized)
                WindowState = FormWindowState.Normal;
            Activate();
        }
    }

}
