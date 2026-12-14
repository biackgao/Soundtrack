using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("声轨")]
[assembly: AssemblyProduct("声轨")]
[assembly: AssemblyDescription("声轨桌面播放器")]
[assembly: AssemblyVersion("1.8.0.0")]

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

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string lpszClass, string lpszWindow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ScreenToClient(IntPtr hWnd, ref Point lpPoint);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool InvalidateRect(IntPtr hWnd, IntPtr lpRect, [MarshalAs(UnmanagedType.Bool)] bool bErase);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
        private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")]
        private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

        private const int GwlStyle = -16;
        private const long WsChild = 0x40000000L;
        private const long WsPopup = 0x80000000L;
        private const long WsThickFrame = 0x00040000L;
        private const uint SwpNoZOrder = 0x0004;
        private const uint SwpFrameChanged = 0x0020;
        private const uint SwpShowWindow = 0x0040;
        private const uint SmtoNormal = 0x0000;

        [StructLayout(LayoutKind.Sequential, Pack = 8, CharSet = CharSet.Unicode)]
        private struct ThumbButton
        {
            public uint dwMask;
            public uint iId;
            public uint iBitmap;
            public IntPtr hIcon;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szTip;
            public uint dwFlags;
        }

        [ComImport]
        [Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ITaskbarList3
        {
            [PreserveSig] int HrInit();
            [PreserveSig] int AddTab(IntPtr hwnd);
            [PreserveSig] int DeleteTab(IntPtr hwnd);
            [PreserveSig] int ActivateTab(IntPtr hwnd);
            [PreserveSig] int SetActiveAlt(IntPtr hwnd);
            [PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
            [PreserveSig] int SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
            [PreserveSig] int SetProgressState(IntPtr hwnd, int tbpFlags);
            [PreserveSig] int RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
            [PreserveSig] int UnregisterTab(IntPtr hwndTab);
            [PreserveSig] int SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
            [PreserveSig] int SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint dwReserved);
            [PreserveSig] int ThumbBarAddButtons(IntPtr hwnd, uint cButtons, [MarshalAs(UnmanagedType.LPArray)] ThumbButton[] pButtons);
            [PreserveSig] int ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, [MarshalAs(UnmanagedType.LPArray)] ThumbButton[] pButtons);
        }

        private const int WmCommand = 0x0111;
        private const int ThbnClicked = 0x1800;
        private const uint ThbIcon = 0x2;
        private const uint ThbTooltip = 0x4;
        private const uint ThbFlags = 0x8;
        private const uint ThbfEnabled = 0x0;
        private const uint ThbfDisabled = 0x1;
        private const uint ThumbPrevId = 101;
        private const uint ThumbPlayId = 102;
        private const uint ThumbNextId = 103;
        private static readonly uint TaskbarCreatedMessage = RegisterWindowMessage("TaskbarButtonCreated");

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowRect
        {
            public int Left, Top, Right, Bottom;
        }

        private readonly int backendPort;
        private readonly WebView2 view;
        private readonly NotifyIcon trayIcon;
        private readonly ContextMenuStrip trayMenu;
        private readonly ToolStripMenuItem trayMini;
        private readonly ToolStripMenuItem trayFullscreen;
        private readonly ToolStripMenuItem trayWallpaper;
        private readonly ToolStripMenuItem trayPlay;
        private readonly ToolStripMenuItem trayPrevious;
        private readonly ToolStripMenuItem trayNext;
        private readonly ToolStripMenuItem trayUnlock;
        private readonly ToolStripMenuItem trayReset;
        private bool exiting;
        private bool? lastSentMaximized;
        private bool mediaKeysEnabled;
        private bool transportEnabled;
        private bool transportPlaying;
        private bool transportTrackLoaded;
        private bool miniMode;
        private bool fullscreenMode;
        private bool wallpaperMode;
        private IntPtr wallpaperHost;
        private IntPtr preWallpaperStyle;
        private Rectangle preFullscreenBounds;
        private FormWindowState preFullscreenState;
        private Rectangle preWallpaperBounds;
        private FormWindowState preWallpaperState;
        private Rectangle normalBounds;
        private FormWindowState normalWindowState;
        private Size normalMinimumSize;
        private ITaskbarList3 taskbarList;
        private bool thumbButtonsAdded;
        private IntPtr thumbPrevIcon;
        private IntPtr thumbPlayIcon;
        private IntPtr thumbPauseIcon;
        private IntPtr thumbNextIcon;
        private CoreWebView2Environment playerEnvironment;
        private string webViewProfileDir;
        private Form hifiniLoginDialog;
        private DesktopLyricsWindow desktopLyrics;
        private readonly JavaScriptSerializer lyricsSerializer = new JavaScriptSerializer { MaxJsonLength = 1000000 };
        private static readonly Regex HiFiNiThreadPattern = new Regex(@"^https://www\.hifini\.com\.cn/thread-[1-9][0-9]{0,17}\.htm$", RegexOptions.Compiled);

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
            trayMini = new ToolStripMenuItem("迷你模式", null, (sender, args) => SetMiniMode(!miniMode));
            trayFullscreen = new ToolStripMenuItem("真全屏 (F11)", null, (sender, args) => SetFullscreen(!fullscreenMode));
            trayWallpaper = new ToolStripMenuItem("设为桌面壁纸", null, (sender, args) => SetWallpaperMode(!wallpaperMode));
            trayMenu.Items.Add(trayMini);
            trayMenu.Items.Add(trayFullscreen);
            trayMenu.Items.Add(trayWallpaper);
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
            if (TaskbarCreatedMessage != 0 && (uint)message.Msg == TaskbarCreatedMessage)
            {
                InitializeTaskbarThumbButtons();
                base.WndProc(ref message);
                return;
            }
            if (message.Msg == WmCommand)
            {
                long wp = message.WParam.ToInt64();
                int hi = (int)((wp >> 16) & 0xFFFF);
                uint lo = (uint)(wp & 0xFFFF);
                if (hi == ThbnClicked)
                {
                    if (lo == ThumbPrevId) SendTransportAction("transport-previous");
                    else if (lo == ThumbPlayId) SendTransportAction("transport-toggle");
                    else if (lo == ThumbNextId) SendTransportAction("transport-next");
                    return;
                }
            }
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
            if (fullscreenMode || wallpaperMode)
            {
                message.Result = IntPtr.Zero;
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
                webViewProfileDir = profile;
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
                        SendWindowState(true);
                        SendLyricsWindowState();
                        SendHostInfo();
                        view.CoreWebView2.PostWebMessageAsString(miniMode ? "mini-mode-on" : "mini-mode-off");
                        view.CoreWebView2.PostWebMessageAsString(fullscreenMode ? "fullscreen-on" : "fullscreen-off");
                        view.CoreWebView2.PostWebMessageAsString(wallpaperMode ? "wallpaper-on" : "wallpaper-off");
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

        private void SendWindowState(bool force = false)
        {
            var browser = view == null ? null : view.CoreWebView2;
            if (browser != null && browser.Source == PlayerUrl)
            {
                bool isMax = WindowState == FormWindowState.Maximized;
                if (!force && lastSentMaximized.HasValue && lastSentMaximized.Value == isMax)
                    return;
                lastSentMaximized = isMax;
                browser.PostWebMessageAsString(isMax ? "maximized" : "restored");
            }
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

        private static IntPtr CreateGlyphIcon(string glyph)
        {
            using (var bmp = new Bitmap(16, 16))
            using (var g = Graphics.FromImage(bmp))
            using (var brush = new SolidBrush(Color.FromArgb(245, 240, 255)))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                if (glyph == "prev")
                {
                    g.FillRectangle(brush, 2, 3, 2, 10);
                    g.FillPolygon(brush, new[] { new Point(13, 3), new Point(5, 8), new Point(13, 13) });
                }
                else if (glyph == "next")
                {
                    g.FillRectangle(brush, 12, 3, 2, 10);
                    g.FillPolygon(brush, new[] { new Point(3, 3), new Point(11, 8), new Point(3, 13) });
                }
                else if (glyph == "pause")
                {
                    g.FillRectangle(brush, 3, 3, 3, 10);
                    g.FillRectangle(brush, 10, 3, 3, 10);
                }
                else
                {
                    g.FillPolygon(brush, new[] { new Point(4, 2), new Point(13, 8), new Point(4, 14) });
                }
                return bmp.GetHicon();
            }
        }

        private ThumbButton[] BuildThumbButtons()
        {
            uint navFlags = transportTrackLoaded ? ThbfEnabled : ThbfDisabled;
            uint playFlags = transportEnabled ? ThbfEnabled : ThbfDisabled;
            return new[]
            {
                new ThumbButton { dwMask = ThbIcon | ThbTooltip | ThbFlags, iId = ThumbPrevId, hIcon = thumbPrevIcon, szTip = "上一首", dwFlags = navFlags },
                new ThumbButton { dwMask = ThbIcon | ThbTooltip | ThbFlags, iId = ThumbPlayId, hIcon = transportPlaying ? thumbPauseIcon : thumbPlayIcon, szTip = transportPlaying ? "暂停" : "播放", dwFlags = playFlags },
                new ThumbButton { dwMask = ThbIcon | ThbTooltip | ThbFlags, iId = ThumbNextId, hIcon = thumbNextIcon, szTip = "下一首", dwFlags = navFlags }
            };
        }

        private void InitializeTaskbarThumbButtons()
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                if (taskbarList == null)
                {
                    var type = Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11d0-958A-006097C9A090"));
                    if (type == null) return;
                    taskbarList = (ITaskbarList3)Activator.CreateInstance(type);
                    taskbarList.HrInit();
                }
                if (thumbPrevIcon == IntPtr.Zero) thumbPrevIcon = CreateGlyphIcon("prev");
                if (thumbPlayIcon == IntPtr.Zero) thumbPlayIcon = CreateGlyphIcon("play");
                if (thumbPauseIcon == IntPtr.Zero) thumbPauseIcon = CreateGlyphIcon("pause");
                if (thumbNextIcon == IntPtr.Zero) thumbNextIcon = CreateGlyphIcon("next");
                var buttons = BuildThumbButtons();
                taskbarList.ThumbBarAddButtons(Handle, (uint)buttons.Length, buttons);
                thumbButtonsAdded = true;
            }
            catch (Exception)
            {
                thumbButtonsAdded = false;
            }
        }

        private void UpdateTaskbarThumbButtons()
        {
            if (!thumbButtonsAdded || taskbarList == null || IsDisposed || !IsHandleCreated) return;
            try
            {
                var buttons = BuildThumbButtons();
                taskbarList.ThumbBarUpdateButtons(Handle, (uint)buttons.Length, buttons);
            }
            catch (Exception) { }
        }

        private void SetMiniMode(bool enabled)
        {
            if (IsDisposed || miniMode == enabled) return;
            if (enabled)
            {
                if (wallpaperMode) SetWallpaperMode(false);
                if (fullscreenMode) SetFullscreen(false);
                normalWindowState = WindowState;
                if (WindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Normal;
                normalBounds = Bounds;
                normalMinimumSize = MinimumSize;
                miniMode = true;
                MinimumSize = new Size(360, 84);
                var area = Screen.FromControl(this).WorkingArea;
                int width = Math.Min(476, Math.Max(380, area.Width - 32));
                int height = 92;
                Bounds = new Rectangle(area.Right - width - 20, area.Bottom - height - 20, width, height);
                TopMost = true;
            }
            else
            {
                miniMode = false;
                TopMost = false;
                if (normalMinimumSize.Width > 0 && normalMinimumSize.Height > 0)
                    MinimumSize = normalMinimumSize;
                if (normalBounds.Width >= MinimumSize.Width && normalBounds.Height >= MinimumSize.Height)
                    Bounds = normalBounds;
                if (normalWindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Maximized;
            }
            if (trayMini != null) trayMini.Text = miniMode ? "恢复完整窗口" : "迷你模式";
            var browser = view == null ? null : view.CoreWebView2;
            if (browser != null && browser.Source == PlayerUrl)
                browser.PostWebMessageAsString(miniMode ? "mini-mode-on" : "mini-mode-off");
            SendWindowState();
        }

        private void SetCornerPreference(int preference)
        {
            if (!IsHandleCreated) return;
            try
            {
                int val = preference;
                DwmSetWindowAttribute(Handle, WindowAttribute.CornerPreference, ref val, sizeof(int));
            }
            catch (Exception) { }
        }

        private void SetFullscreen(bool enabled)
        {
            if (IsDisposed || !IsHandleCreated || fullscreenMode == enabled) return;
            if (enabled)
            {
                if (wallpaperMode) SetWallpaperMode(false);
                if (miniMode) SetMiniMode(false);
                preFullscreenState = WindowState;
                if (WindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Normal;
                preFullscreenBounds = Bounds;
                fullscreenMode = true;
                SetCornerPreference(1);
                var screen = Screen.FromControl(this).Bounds;
                Bounds = screen;
                SetWindowPos(Handle, IntPtr.Zero, screen.Left, screen.Top, screen.Width, screen.Height, SwpFrameChanged | SwpShowWindow);
                if (taskbarList != null) { try { taskbarList.MarkFullscreenWindow(Handle, true); } catch (Exception) { } }
                Activate();
            }
            else
            {
                fullscreenMode = false;
                if (taskbarList != null) { try { taskbarList.MarkFullscreenWindow(Handle, false); } catch (Exception) { } }
                SetCornerPreference(2);
                if (preFullscreenBounds.Width >= MinimumSize.Width && preFullscreenBounds.Height >= MinimumSize.Height)
                    Bounds = preFullscreenBounds;
                SetWindowPos(Handle, IntPtr.Zero, Bounds.Left, Bounds.Top, Bounds.Width, Bounds.Height, SwpNoZOrder | SwpFrameChanged | SwpShowWindow);
                if (preFullscreenState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Maximized;
            }
            if (trayFullscreen != null) trayFullscreen.Text = fullscreenMode ? "退出真全屏 (F11)" : "真全屏 (F11)";
            var browser = view == null ? null : view.CoreWebView2;
            if (browser != null && browser.Source == PlayerUrl)
                browser.PostWebMessageAsString(fullscreenMode ? "fullscreen-on" : "fullscreen-off");
            SendWindowState(true);
        }

        private static IntPtr FindDesktopWallpaperHost()
        {
            IntPtr progman = FindWindow("Progman", null);
            if (progman == IntPtr.Zero) return IntPtr.Zero;
            IntPtr result;
            SendMessageTimeout(progman, 0x052C, new IntPtr(0xD), new IntPtr(1), SmtoNormal, 1000, out result);
            IntPtr workerW = IntPtr.Zero;
            EnumWindows(delegate (IntPtr topHandle, IntPtr lParam)
            {
                IntPtr shellView = FindWindowEx(topHandle, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (shellView != IntPtr.Zero)
                {
                    workerW = FindWindowEx(IntPtr.Zero, topHandle, "WorkerW", null);
                    if (workerW == IntPtr.Zero && topHandle == progman)
                        workerW = FindWindowEx(progman, shellView, "WorkerW", null);
                    if (workerW == IntPtr.Zero && topHandle == progman)
                        workerW = FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            return workerW;
        }

        private void SetWallpaperMode(bool enabled)
        {
            if (IsDisposed || !IsHandleCreated || wallpaperMode == enabled) return;
            var browser = view == null ? null : view.CoreWebView2;
            if (enabled)
            {
                IntPtr host = FindDesktopWallpaperHost();
                if (host == IntPtr.Zero)
                {
                    MessageBox.Show(this, "当前桌面环境未能找到壁纸承载层，请尝试使用「真全屏 (F11)」。", "声轨", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                if (fullscreenMode) SetFullscreen(false);
                if (miniMode) SetMiniMode(false);
                preWallpaperState = WindowState;
                if (WindowState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Normal;
                preWallpaperBounds = Bounds;
                preWallpaperStyle = GetWindowLongPtr64(Handle, GwlStyle);
                wallpaperHost = host;
                wallpaperMode = true;
                SetCornerPreference(1);
                var screen = Screen.FromControl(this).Bounds;
                long style = preWallpaperStyle.ToInt64();
                style = (style & ~WsPopup & ~WsThickFrame) | WsChild;
                SetWindowLongPtr64(Handle, GwlStyle, new IntPtr(style));
                SetParent(Handle, host);
                Point origin = new Point(screen.Left, screen.Top);
                ScreenToClient(host, ref origin);
                SetWindowPos(Handle, IntPtr.Zero, origin.X, origin.Y, screen.Width, screen.Height, SwpNoZOrder | SwpFrameChanged | SwpShowWindow);
                if (trayWallpaper != null) trayWallpaper.Text = "退出桌面壁纸";
                if (browser != null && browser.Source == PlayerUrl)
                    browser.PostWebMessageAsString("wallpaper-on");
            }
            else
            {
                IntPtr oldHost = wallpaperHost;
                wallpaperMode = false;
                wallpaperHost = IntPtr.Zero;
                SetParent(Handle, IntPtr.Zero);
                if (preWallpaperStyle != IntPtr.Zero)
                    SetWindowLongPtr64(Handle, GwlStyle, preWallpaperStyle);
                SetCornerPreference(2);
                if (preWallpaperBounds.Width >= MinimumSize.Width && preWallpaperBounds.Height >= MinimumSize.Height)
                    Bounds = preWallpaperBounds;
                SetWindowPos(Handle, IntPtr.Zero, Bounds.Left, Bounds.Top, Bounds.Width, Bounds.Height, SwpNoZOrder | SwpFrameChanged | SwpShowWindow);
                if (preWallpaperState == FormWindowState.Maximized)
                    WindowState = FormWindowState.Maximized;
                if (oldHost != IntPtr.Zero)
                    InvalidateRect(oldHost, IntPtr.Zero, true);
                if (trayWallpaper != null) trayWallpaper.Text = "设为桌面壁纸";
                if (browser != null && browser.Source == PlayerUrl)
                    browser.PostWebMessageAsString("wallpaper-off");
                Show();
                Activate();
                SendWindowState(true);
            }
        }

        private void UpdateTransport(bool enabled, bool playing, bool trackLoaded)
        {
            transportEnabled = enabled;
            transportPlaying = playing;
            transportTrackLoaded = trackLoaded;
            trayPlay.Text = playing ? "暂停" : "播放";
            trayPlay.Enabled = enabled;
            trayPrevious.Enabled = trayNext.Enabled = trackLoaded;
            SetMediaKeys(trackLoaded);
            UpdateTaskbarThumbButtons();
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
                case "\"hifini-login-open\"":
                    OpenHiFiNiLoginDialog();
                    break;
                case "\"mini-mode-enter\"":
                    SetMiniMode(true);
                    break;
                case "\"mini-mode-exit\"":
                    SetMiniMode(false);
                    break;
                case "\"toggle-fullscreen\"":
                    SetFullscreen(!fullscreenMode);
                    break;
                case "\"toggle-wallpaper\"":
                    SetWallpaperMode(!wallpaperMode);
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
                    if (TryHandleCustomMessage(args.WebMessageAsJson))
                        break;
                    if (desktopLyrics != null && desktopLyrics.Visible)
                        ForwardLyrics(args.WebMessageAsJson);
                    break;
            }
        }

        private bool TryHandleCustomMessage(string json)
        {
            if (string.IsNullOrEmpty(json) || json.Length > 4096 || !json.StartsWith("{", StringComparison.Ordinal))
                return false;
            try
            {
                var payload = lyricsSerializer.DeserializeObject(json) as Dictionary<string, object>;
                if (payload == null)
                    return false;
                object kindObj;
                if (!payload.TryGetValue("kind", out kindObj) || kindObj == null)
                    return false;
                string kind = kindObj as string;
                if (kind == "open-hifini-thread")
                {
                    object urlObj;
                    string url = payload.TryGetValue("url", out urlObj) ? urlObj as string : null;
                    if (!string.IsNullOrEmpty(url) && HiFiNiThreadPattern.IsMatch(url))
                    {
                        try
                        {
                            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                        }
                        catch (Exception)
                        {
                            MessageBox.Show(this, "无法打开默认浏览器，请手动访问：\r\n" + url, "HiFiNi 音乐磁场");
                        }
                    }
                    return true;
                }
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            return false;
        }

        private void SendHiFiNiLoginResult(string kind, string cookie)
        {
            if (IsDisposed || view == null || view.CoreWebView2 == null)
                return;
            if (cookie != null)
            {
                view.CoreWebView2.PostWebMessageAsJson(lyricsSerializer.Serialize(new
                {
                    kind = kind,
                    cookie = cookie
                }));
            }
            else
            {
                view.CoreWebView2.PostWebMessageAsJson(lyricsSerializer.Serialize(new
                {
                    kind = kind
                }));
            }
        }

        private async void OpenHiFiNiLoginDialog()
        {
            if (thumbPrevIcon != IntPtr.Zero) { DestroyIcon(thumbPrevIcon); thumbPrevIcon = IntPtr.Zero; }
            if (thumbPlayIcon != IntPtr.Zero) { DestroyIcon(thumbPlayIcon); thumbPlayIcon = IntPtr.Zero; }
            if (thumbPauseIcon != IntPtr.Zero) { DestroyIcon(thumbPauseIcon); thumbPauseIcon = IntPtr.Zero; }
            if (thumbNextIcon != IntPtr.Zero) { DestroyIcon(thumbNextIcon); thumbNextIcon = IntPtr.Zero; }
            if (taskbarList != null) { try { Marshal.ReleaseComObject(taskbarList); } catch (Exception) { } taskbarList = null; }
            if (hifiniLoginDialog != null && !hifiniLoginDialog.IsDisposed)
            {
                hifiniLoginDialog.Activate();
                return;
            }
            if (string.IsNullOrWhiteSpace(webViewProfileDir))
            {
                SendHiFiNiLoginResult("hifini-login-error", null);
                return;
            }

            var dialog = new Form
            {
                Text = "登录 HiFiNi 音乐磁场",
                Icon = Icon,
                StartPosition = FormStartPosition.CenterParent,
                ClientSize = new Size(1040, 740),
                MinimumSize = new Size(760, 520),
                BackColor = Color.FromArgb(20, 18, 27),
                ForeColor = Color.FromArgb(240, 236, 248)
            };

            var bar = new Panel
            {
                Dock = DockStyle.Top,
                Height = 46,
                BackColor = Color.FromArgb(26, 22, 37),
                Padding = new Padding(12, 8, 12, 8)
            };

            var cancelBtn = new Button
            {
                Text = "取消",
                Dock = DockStyle.Right,
                Width = 74,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(44, 38, 60),
                ForeColor = Color.FromArgb(236, 230, 246),
                Cursor = Cursors.Hand
            };
            cancelBtn.FlatAppearance.BorderColor = Color.FromArgb(74, 64, 98);

            var spacer = new Panel { Dock = DockStyle.Right, Width = 8 };

            var captureBtn = new Button
            {
                Text = "我已登录，读取凭据",
                Dock = DockStyle.Right,
                Width = 160,
                Enabled = false,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(118, 224, 194),
                ForeColor = Color.FromArgb(20, 18, 27),
                Cursor = Cursors.Hand
            };
            captureBtn.FlatAppearance.BorderSize = 0;

            var statusLabel = new Label
            {
                Text = "正在加载 HiFiNi 登录页… 登录后将自动读取个人 Cookie 并仅加密保存在本机。",
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleLeft,
                AutoEllipsis = true,
                ForeColor = Color.FromArgb(208, 198, 226)
            };

            bar.Controls.Add(statusLabel);
            bar.Controls.Add(captureBtn);
            bar.Controls.Add(spacer);
            bar.Controls.Add(cancelBtn);

            var loginView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(20, 18, 27)
            };

            dialog.Controls.Add(loginView);
            dialog.Controls.Add(bar);

            bool completed = false;
            bool extracting = false;
            hifiniLoginDialog = dialog;

            Func<bool, Task> tryExtract = async manual =>
            {
                if (completed || extracting || dialog.IsDisposed || loginView.CoreWebView2 == null)
                    return;
                extracting = true;
                try
                {
                    var cookies = await loginView.CoreWebView2.CookieManager.GetCookiesAsync("https://www.hifini.com.cn/");
                    if (completed || dialog.IsDisposed)
                        return;

                    var pairs = new List<string>();
                    bool hasAuthToken = false;
                    if (cookies != null)
                    {
                        for (int i = 0; i < cookies.Count; i++)
                        {
                            var c = cookies[i];
                            if (c == null || string.IsNullOrEmpty(c.Name) || string.IsNullOrEmpty(c.Value))
                                continue;
                            string domain = (c.Domain ?? string.Empty).TrimStart('.').ToLowerInvariant();
                            if (domain != "hifini.com.cn" && !domain.EndsWith(".hifini.com.cn", StringComparison.Ordinal))
                                continue;
                            string cleanName = c.Name.Replace("\r", "").Replace("\n", "").Trim();
                            string cleanValue = c.Value.Replace("\r", "").Replace("\n", "").Trim();
                            if (cleanName.Length == 0 || cleanValue.Length == 0)
                                continue;
                            pairs.Add(cleanName + "=" + cleanValue);
                            string lowerName = cleanName.ToLowerInvariant();
                            if (lowerName == "bbs_token" || lowerName.IndexOf("token", StringComparison.Ordinal) >= 0)
                                hasAuthToken = true;
                        }
                    }

                    string currentUrl = loginView.CoreWebView2.Source ?? string.Empty;
                    bool onLoginPage = currentUrl.IndexOf("user-login", StringComparison.OrdinalIgnoreCase) >= 0
                        || currentUrl.IndexOf("user-create", StringComparison.OrdinalIgnoreCase) >= 0;

                    if (pairs.Count > 0 && (manual || (!onLoginPage && hasAuthToken)))
                    {
                        string header = string.Join("; ", pairs.ToArray());
                        completed = true;
                        SendHiFiNiLoginResult("hifini-login-cookie", header);
                        dialog.Close();
                    }
                    else if (manual)
                    {
                        statusLabel.Text = "尚未检测到登录凭据，请先完成登录后再点击右侧按钮。";
                    }
                }
                catch (Exception)
                {
                    if (manual && !dialog.IsDisposed)
                        statusLabel.Text = "读取凭据失败，请重试或改用手动绑定。";
                }
                finally
                {
                    extracting = false;
                }
            };

            cancelBtn.Click += (s, e) => dialog.Close();
            captureBtn.Click += async (s, e) => await tryExtract(true);
            dialog.FormClosed += (s, e) =>
            {
                if (hifiniLoginDialog == dialog)
                    hifiniLoginDialog = null;
                if (!completed)
                    SendHiFiNiLoginResult("hifini-login-cancelled", null);
                loginView.Dispose();
            };

            dialog.Show(this);

            try
            {
                string loginProfile = Path.Combine(webViewProfileDir, "HiFiNiLogin");
                var loginEnv = await CoreWebView2Environment.CreateAsync(null, loginProfile, null);
                if (dialog.IsDisposed)
                    return;
                await loginView.EnsureCoreWebView2Async(loginEnv);
                if (dialog.IsDisposed)
                    return;

                loginView.CoreWebView2.Settings.AreDevToolsEnabled = false;
                loginView.CoreWebView2.NavigationStarting += (s, nav) =>
                {
                    Uri target;
                    if (!Uri.TryCreate(nav.Uri, UriKind.Absolute, out target)
                        || (target.Scheme != Uri.UriSchemeHttps && target.Scheme != Uri.UriSchemeHttp))
                    {
                        nav.Cancel = true;
                    }
                };
                loginView.CoreWebView2.NewWindowRequested += (s, req) =>
                {
                    req.Handled = true;
                    Uri target;
                    if (Uri.TryCreate(req.Uri, UriKind.Absolute, out target)
                        && (target.Scheme == Uri.UriSchemeHttps || target.Scheme == Uri.UriSchemeHttp))
                    {
                        loginView.CoreWebView2.Navigate(req.Uri);
                    }
                };
                loginView.CoreWebView2.NavigationCompleted += async (s, nav) =>
                {
                    if (dialog.IsDisposed)
                        return;
                    captureBtn.Enabled = true;
                    string src = loginView.CoreWebView2.Source ?? string.Empty;
                    if (src.IndexOf("user-login", StringComparison.OrdinalIgnoreCase) >= 0)
                        statusLabel.Text = "请在下方登录 HiFiNi，登录成功后自动读取（或点击右侧按钮）。";
                    else if (nav.IsSuccess)
                        await tryExtract(false);
                };
                loginView.CoreWebView2.Navigate("https://www.hifini.com.cn/user-login.htm");
            }
            catch (Exception)
            {
                completed = true;
                SendHiFiNiLoginResult("hifini-login-error", null);
                if (!dialog.IsDisposed)
                    dialog.Close();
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
            if (wallpaperMode) SetWallpaperMode(false);
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= DisplaySettingsChanged;
            Microsoft.Win32.SystemEvents.UserPreferenceChanged -= WorkingAreaChanged;
            SetMediaKeys(false);
            trayIcon.Dispose();
            trayMenu.Dispose();
            if (thumbPrevIcon != IntPtr.Zero) { DestroyIcon(thumbPrevIcon); thumbPrevIcon = IntPtr.Zero; }
            if (thumbPlayIcon != IntPtr.Zero) { DestroyIcon(thumbPlayIcon); thumbPlayIcon = IntPtr.Zero; }
            if (thumbPauseIcon != IntPtr.Zero) { DestroyIcon(thumbPauseIcon); thumbPauseIcon = IntPtr.Zero; }
            if (thumbNextIcon != IntPtr.Zero) { DestroyIcon(thumbNextIcon); thumbNextIcon = IntPtr.Zero; }
            if (taskbarList != null) { try { Marshal.ReleaseComObject(taskbarList); } catch (Exception) { } taskbarList = null; }
            if (hifiniLoginDialog != null && !hifiniLoginDialog.IsDisposed)
            {
                hifiniLoginDialog.Close();
                hifiniLoginDialog.Dispose();
            }
            if (desktopLyrics != null)
            {
                desktopLyrics.SavePlacement();
                desktopLyrics.Dispose();
            }
            base.OnFormClosed(args);
        }

        private void ExitPlayer()
        {
            if (wallpaperMode) SetWallpaperMode(false);
            if (fullscreenMode) SetFullscreen(false);
            exiting = true;
            Close();
        }

        public void Present()
        {
            if (wallpaperMode)
            {
                SetWallpaperMode(false);
                return;
            }
            if (!Visible)
                Show();
            if (WindowState == FormWindowState.Minimized)
                WindowState = FormWindowState.Normal;
            Activate();
        }
    }

}
