using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static partial class SoundtrackLauncher
{
    public sealed class DesktopLyricsUpdate
    {
        public string Kind { get; set; }
        public double Time { get; set; }
        public double Rate { get; set; }
        public bool Playing { get; set; }
        public string Label { get; set; }
        public DesktopLyricLine[] Lines { get; set; }
    }

    public sealed class DesktopLyricLine
    {
        public double T { get; set; }
        public DesktopLyricWord[] Words { get; set; }
    }

    public sealed class DesktopLyricWord
    {
        public string Text { get; set; }
        public double? T { get; set; }
        public double? End { get; set; }
    }

    private sealed class DesktopLyricsWindow : Form
    {
        private const int ExStyle = -20;
        private const int TransparentStyle = 0x20;
        private const int LayeredStyle = 0x80000;
        private const int ToolWindowStyle = 0x80;
        private const int ThickFrameStyle = 0x40000;
        private const int CalculateClientArea = 0x83;
        private const int HitTestMessage = 0x84;
        private const int TransparentHit = -1;
        private const int ClientHit = 1;
        private const int CaptionHit = 2;
        private const int ToolWidth = 30;

        private readonly Timer timer = new Timer { Interval = 33 };
        private readonly Stopwatch clock = Stopwatch.StartNew();
        private readonly string placementFile;
        private DesktopLyricLine[] lines = new DesktopLyricLine[0];
        private DesktopLyricsUpdate timing;
        private double received;
        private bool lastHover;
        private int mouseOperation;
        private Point mouseOrigin;
        private Rectangle startBounds;

        public bool Locked { get; private set; }
        public event EventHandler HiddenByUser;
        public event EventHandler LockChanged;

        public DesktopLyricsWindow(string profile, Rectangle workingArea)
        {
            placementFile = Path.Combine(profile, "desktop-lyrics-position.txt");
            Text = "声轨桌面歌词";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            MinimumSize = new Size(220, 60);
            TopMost = true;
            Bounds = DefaultPlacement(workingArea);
            RestorePlacement();
            EnsureOnScreen(workingArea);
            timer.Tick += (sender, args) =>
            {
                if (ToolsVisible != lastHover || (timing != null && timing.Playing)) RenderFrame();
            };
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                parameters.Style |= ThickFrameStyle;
                parameters.ExStyle |= LayeredStyle | ToolWindowStyle;
                if (Locked) parameters.ExStyle |= TransparentStyle;
                return parameters;
            }
        }

        private bool ToolsVisible { get { return !Locked && Bounds.Contains(Cursor.Position); } }

        protected override void OnVisibleChanged(EventArgs args)
        {
            base.OnVisibleChanged(args);
            if (timer == null) return;
            if (Visible)
            {
                RenderFrame();
                timer.Start();
            }
            else
            {
                timer.Stop();
                SavePlacement();
            }
        }

        protected override void OnResize(EventArgs args)
        {
            base.OnResize(args);
            if (timer != null) RenderFrame();
        }

        protected override void OnPaintBackground(PaintEventArgs args) { }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == CalculateClientArea && message.WParam != IntPtr.Zero)
            {
                message.Result = IntPtr.Zero;
                return;
            }
            if (message.Msg == HitTestMessage)
            {
                message.Result = new IntPtr(Locked ? TransparentHit : ClientHit);
                return;
            }
            base.WndProc(ref message);
        }

        private int WindowHit(Point point)
        {
            if (Locked) return TransparentHit;
            for (int index = 0; index < 3; index++)
                if (ToolBounds(index).Contains(point)) return ClientHit;

            const int edge = 8;
            bool left = point.X < edge, right = point.X >= ClientSize.Width - edge;
            bool top = point.Y < edge, bottom = point.Y >= ClientSize.Height - edge;
            if (top) return left ? 13 : right ? 14 : 12;
            if (bottom) return left ? 16 : right ? 17 : 15;
            if (left) return 10;
            if (right) return 11;
            return CaptionHit;
        }

        private Rectangle ToolBounds(int index)
        {
            return new Rectangle(ClientSize.Width - (3 - index) * ToolWidth - 8, 8, ToolWidth - 4, 24);
        }

        protected override void OnMouseDown(MouseEventArgs args)
        {
            base.OnMouseDown(args);
            if (Locked || args.Button != MouseButtons.Left) return;
            var operation = WindowHit(args.Location);
            if (operation == ClientHit) return;
            mouseOrigin = Cursor.Position;
            startBounds = Bounds;
            mouseOperation = operation;
            Capture = true;
        }

        protected override void OnMouseMove(MouseEventArgs args)
        {
            base.OnMouseMove(args);
            var operation = mouseOperation == 0 ? WindowHit(args.Location) : mouseOperation;
            switch (operation)
            {
                case 10: case 11: Cursor = Cursors.SizeWE; break;
                case 12: case 15: Cursor = Cursors.SizeNS; break;
                case 13: case 17: Cursor = Cursors.SizeNWSE; break;
                case 14: case 16: Cursor = Cursors.SizeNESW; break;
                case CaptionHit: Cursor = Cursors.SizeAll; break;
                default: Cursor = Cursors.Default; break;
            }
            if (mouseOperation == 0) return;

            var point = Cursor.Position;
            int dx = point.X - mouseOrigin.X, dy = point.Y - mouseOrigin.Y;
            if (operation == CaptionHit)
            {
                Location = new Point(startBounds.Left + dx, startBounds.Top + dy);
                return;
            }

            int left = startBounds.Left, top = startBounds.Top, right = startBounds.Right, bottom = startBounds.Bottom;
            if (operation == 10 || operation == 13 || operation == 16) left = Math.Min(right - MinimumSize.Width, left + dx);
            if (operation == 11 || operation == 14 || operation == 17) right = Math.Max(left + MinimumSize.Width, right + dx);
            if (operation == 12 || operation == 13 || operation == 14) top = Math.Min(bottom - MinimumSize.Height, top + dy);
            if (operation == 15 || operation == 16 || operation == 17) bottom = Math.Max(top + MinimumSize.Height, bottom + dy);
            Bounds = Rectangle.FromLTRB(left, top, right, bottom);
        }

        protected override void OnMouseCaptureChanged(EventArgs args)
        {
            base.OnMouseCaptureChanged(args);
            if (!Capture && mouseOperation != 0)
            {
                mouseOperation = 0;
                EnsureOnScreen(Screen.FromRectangle(Bounds).WorkingArea);
                SavePlacement();
            }
        }

        protected override void OnMouseUp(MouseEventArgs args)
        {
            base.OnMouseUp(args);
            if (Locked || args.Button != MouseButtons.Left) return;
            if (mouseOperation != 0)
            {
                mouseOperation = 0;
                Capture = false;
                EnsureOnScreen(Screen.FromRectangle(Bounds).WorkingArea);
                SavePlacement();
                return;
            }
            if (ToolBounds(0).Contains(args.Location))
            {
                TopMost = !TopMost;
                SavePlacement();
                RenderFrame();
            }
            else if (ToolBounds(1).Contains(args.Location)) ToggleLock();
            else if (ToolBounds(2).Contains(args.Location)) HideByUser();
        }

        public void ToggleLock()
        {
            SetLocked(!Locked);
        }

        private void SetLocked(bool locked)
        {
            Locked = locked;
            int style = GetWindowLong(Handle, ExStyle);
            SetWindowLong(Handle, ExStyle, Locked ? style | TransparentStyle : style & ~TransparentStyle);
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
            RenderFrame();
            SavePlacement();
            var changed = LockChanged;
            if (changed != null) changed(this, EventArgs.Empty);
        }

        private void HideByUser()
        {
            Hide();
            var hidden = HiddenByUser;
            if (hidden != null) hidden(this, EventArgs.Empty);
        }

        protected override void OnFormClosing(FormClosingEventArgs args)
        {
            if (args.CloseReason == CloseReason.UserClosing || args.CloseReason == CloseReason.TaskManagerClosing ||
                args.CloseReason == CloseReason.None)
            {
                args.Cancel = true;
                HideByUser();
            }
            base.OnFormClosing(args);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) timer.Stop();
            base.Dispose(disposing);
            if (disposing) timer.Dispose();
        }

        public void UpdateLyrics(DesktopLyricsUpdate update)
        {
            timing = update;
            if (update.Lines != null) lines = update.Lines;
            received = clock.Elapsed.TotalSeconds;
            RenderFrame();
        }

        private void RenderFrame()
        {
            if (!Visible || Width < 2 || Height < 2 || !IsHandleCreated) return;
            lastHover = ToolsVisible;
            double time = timing == null ? 0 : timing.Time +
                (timing.Playing ? Math.Max(0, clock.Elapsed.TotalSeconds - received) * timing.Rate : 0);
            var active = Array.FindLast(lines, line => line.T <= time);
            using (var bitmap = new Bitmap(Width, Height, PixelFormat.Format32bppPArgb))
            {
                using (var graphics = Graphics.FromImage(bitmap))
                {
                    graphics.Clear(Color.FromArgb(Locked ? 0 : 1, 0, 0, 0));
                    graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    graphics.SmoothingMode = SmoothingMode.AntiAlias;
                    DrawLyrics(graphics, active, time);
                    if (lastHover) DrawTools(graphics);
                }
                UpdateBitmap(bitmap);
            }
        }

        private sealed class WordBox
        {
            public DesktopLyricWord Word;
            public float Width;
        }

        private static List<List<WordBox>> WrapWords(Graphics graphics, Font font, StringFormat format, DesktopLyricWord[] words, float width)
        {
            var rows = new List<List<WordBox>>();
            var row = new List<WordBox>();
            float used = 0;
            foreach (var word in words)
            {
                if (string.IsNullOrEmpty(word.Text)) continue;
                float size = graphics.MeasureString(word.Text, font, int.MaxValue, format).Width;
                if (row.Count > 0 && used + size > width)
                {
                    rows.Add(row);
                    row = new List<WordBox>();
                    used = 0;
                }
                row.Add(new WordBox { Word = word, Width = size });
                used += size;
            }
            if (row.Count > 0) rows.Add(row);
            return rows;
        }

        private void DrawLyrics(Graphics graphics, DesktopLyricLine line, double time)
        {
            var words = line == null || line.Words == null || line.Words.Length == 0
                ? new[] { new DesktopLyricWord { Text = timing == null || timing.Label == "等待播放" ? "等待播放" :
                    lines.Length == 0 ? "暂无同步歌词" : "等待歌词" } }
                : line.Words;
            using (var format = (StringFormat)StringFormat.GenericTypographic.Clone())
            using (var shadow = new SolidBrush(Color.FromArgb(205, 12, 7, 18)))
            using (var baseColor = new SolidBrush(Color.FromArgb(245, 234, 225, 249)))
            using (var highlight = new SolidBrush(Color.FromArgb(255, 255, 194, 106)))
            {
                format.FormatFlags |= StringFormatFlags.MeasureTrailingSpaces | StringFormatFlags.NoWrap;
                float available = Width - 30;
                float size = Math.Min(62, Math.Max(16, Height * .32f));
                Font font = null;
                List<List<WordBox>> rows;
                float lineHeight;
                try
                {
                    do
                    {
                        if (font != null) font.Dispose();
                        font = new Font("Microsoft YaHei UI", size, FontStyle.Bold, GraphicsUnit.Pixel);
                        rows = WrapWords(graphics, font, format, words, available);
                        lineHeight = font.GetHeight(graphics) + 2;
                        if (size <= 12 || (rows.Count * lineHeight <= Height - 12 &&
                            rows.TrueForAll(row => row.TrueForAll(word => word.Width <= available)))) break;
                        size = Math.Max(12, size * .83f);
                    } while (true);

                    float y = (Height - rows.Count * lineHeight) / 2;
                    foreach (var row in rows)
                    {
                        float total = 0;
                        foreach (var word in row) total += word.Width;
                        float x = (Width - total) / 2;
                        foreach (var word in row)
                        {
                            graphics.DrawString(word.Word.Text, font, shadow, x - 1, y + 1, format);
                            graphics.DrawString(word.Word.Text, font, shadow, x + 1, y + 2, format);
                            graphics.DrawString(word.Word.Text, font, baseColor, x, y, format);
                            if (word.Word.T.HasValue && word.Word.End.HasValue && time > word.Word.T.Value)
                            {
                                double span = Math.Max(.04, word.Word.End.Value - word.Word.T.Value);
                                float fill = (float)Math.Min(1, (time - word.Word.T.Value) / span);
                                var state = graphics.Save();
                                graphics.SetClip(new RectangleF(x, y, word.Width * fill, lineHeight));
                                graphics.DrawString(word.Word.Text, font, highlight, x, y, format);
                                graphics.Restore(state);
                            }
                            x += word.Width;
                        }
                        y += lineHeight;
                    }
                }
                finally { if (font != null) font.Dispose(); }
            }
        }

        private void DrawTools(Graphics graphics)
        {
            using (var outline = new Pen(Color.FromArgb(130, 172, 133, 183)))
            using (var surface = new SolidBrush(Color.FromArgb(182, 30, 24, 42)))
            using (var soft = new Pen(Color.FromArgb(231, 234, 218, 246), 1.35f))
            using (var gold = new Pen(Color.FromArgb(255, 255, 187, 117), 1.35f))
            {
                graphics.DrawRectangle(outline, 1, 1, Width - 3, Height - 3);
                for (int i = 0; i < 3; i++) graphics.FillRectangle(surface, ToolBounds(i));
                var pin = ToolBounds(0);
                int x = pin.Left + 13, y = pin.Top + 5;
                var pinPen = TopMost ? gold : soft;
                graphics.DrawLines(pinPen, new[] { new Point(x - 3, y), new Point(x + 3, y), new Point(x + 2, y + 5),
                    new Point(x + 4, y + 8), new Point(x - 4, y + 8), new Point(x - 2, y + 5), new Point(x - 3, y) });
                graphics.DrawLine(pinPen, x, y + 8, x, y + 14);

                var lockButton = ToolBounds(1);
                x = lockButton.Left + 8; y = lockButton.Top + 6;
                graphics.DrawArc(soft, x + 2, y, 6, 8, 180, 180);
                graphics.DrawRectangle(soft, x, y + 4, 10, 8);
                graphics.DrawLine(soft, x + 5, y + 7, x + 5, y + 9);

                var close = ToolBounds(2);
                x = close.Left + 8; y = close.Top + 7;
                graphics.DrawLine(soft, x, y, x + 10, y + 10);
                graphics.DrawLine(soft, x + 10, y, x, y + 10);
            }
        }

        private void UpdateBitmap(Bitmap bitmap)
        {
            IntPtr screen = GetDC(IntPtr.Zero);
            IntPtr memory = CreateCompatibleDC(screen);
            IntPtr handle = IntPtr.Zero, previous = IntPtr.Zero;
            try
            {
                handle = bitmap.GetHbitmap(Color.FromArgb(0));
                previous = SelectObject(memory, handle);
                var size = new Size(bitmap.Width, bitmap.Height);
                var origin = Point.Empty;
                var blend = new Blend { Alpha = 255, AlphaFormat = 1 };
                UpdateLayeredWindow(Handle, screen, IntPtr.Zero, ref size, memory, ref origin, 0, ref blend, 2);
            }
            finally
            {
                if (previous != IntPtr.Zero) SelectObject(memory, previous);
                if (handle != IntPtr.Zero) DeleteObject(handle);
                DeleteDC(memory);
                ReleaseDC(IntPtr.Zero, screen);
            }
        }

        private string lastPlacement;

        private Rectangle DefaultPlacement(Rectangle area)
        {
            int width = Math.Max(MinimumSize.Width, Math.Min(750, area.Width - 28));
            int height = Math.Max(MinimumSize.Height, Math.Min(116, area.Height));
            return new Rectangle(area.Left + Math.Max(0, (area.Width - width) / 2),
                Math.Max(area.Top, area.Bottom - height - 34), width, height);
        }

        public void ResetPlacement(Rectangle workingArea)
        {
            Bounds = DefaultPlacement(workingArea);
            SetLocked(false);
        }

        public void EnsureOnScreen(Rectangle fallbackWorkingArea)
        {
            Rectangle current = Bounds;
            Rectangle target = fallbackWorkingArea;
            long best = 0;
            foreach (Screen screen in Screen.AllScreens)
            {
                Rectangle area = screen.WorkingArea;
                Rectangle visible = Rectangle.Intersect(current, area);
                long score = (long)visible.Width * visible.Height;
                if (score > best)
                {
                    best = score;
                    target = area;
                }
                // Keep the drag surface and the top-right controls accessible.
                if (visible.Width >= MinimumSize.Width && visible.Height >= 50 &&
                    current.Top >= area.Top && current.Right <= area.Right &&
                    current.Width <= area.Width && current.Height <= area.Height &&
                    current.Height >= MinimumSize.Height) return;
            }
            if (target.Width <= 0 || target.Height <= 0) return;
            int width = Math.Max(MinimumSize.Width, Math.Min(current.Width, target.Width));
            int height = Math.Max(MinimumSize.Height, Math.Min(current.Height, target.Height));
            Rectangle corrected = new Rectangle(
                Math.Max(target.Left, Math.Min(current.Left, target.Right - width)),
                Math.Max(target.Top, Math.Min(current.Top, target.Bottom - height)), width, height);
            if (corrected == current) return;
            Bounds = corrected;
            SavePlacement();
        }

        public void SavePlacement()
        {
            if (placementFile == null || IsDisposed) return;
            try
            {
                string value = string.Format("{0},{1},{2},{3},{4},{5}", Left, Top, TopMost, Width, Height, Locked);
                if (value == lastPlacement) return;
                Directory.CreateDirectory(Path.GetDirectoryName(placementFile));
                File.WriteAllText(placementFile, value);
                lastPlacement = value;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private void RestorePlacement()
        {
            try
            {
                if (!File.Exists(placementFile)) return;
                lastPlacement = File.ReadAllText(placementFile);
                var saved = lastPlacement.Split(',');
                int x, y, width, height;
                bool pinned, locked;
                if (saved.Length >= 3 && bool.TryParse(saved[2], out pinned)) TopMost = pinned;
                if (saved.Length >= 6 && bool.TryParse(saved[5], out locked)) Locked = locked;
                if (saved.Length < 2 || !int.TryParse(saved[0], out x) || !int.TryParse(saved[1], out y)) return;
                if (saved.Length >= 5 && int.TryParse(saved[3], out width) && int.TryParse(saved[4], out height) &&
                    width >= MinimumSize.Width && height >= MinimumSize.Height)
                {
                    foreach (Screen screen in Screen.AllScreens)
                    {
                        if (width > screen.WorkingArea.Width || height > screen.WorkingArea.Height) continue;
                        Size = new Size(width, height);
                        break;
                    }
                }
                if ((long)x + Width > int.MaxValue || (long)y + Height > int.MaxValue) return;
                Location = new Point(x, y);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct Blend { public byte Operation, Flags, Alpha, AlphaFormat; }

        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
        [DllImport("user32.dll", EntryPoint="GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll", EntryPoint="SetWindowLongW")] private static extern int SetWindowLong(IntPtr window, int index, int value);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr destination, IntPtr position,
            ref Size size, IntPtr source, ref Point origin, uint colorKey, ref Blend blend, uint flags);
    }
}
