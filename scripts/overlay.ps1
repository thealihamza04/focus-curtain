# Full-screen overlay and chimes for the screensaver mod. Windows PowerShell 5.1, no network.
#   -Mode screensaver : dark on every monitor with the project title, once idle
#   -Mode gradient    : the question screen on every monitor, at once
#   -Mode sound       : plays -Sound and exits
#   -Mode pick        : asks for a picture file, prints its path and exits
#   -Mode speak       : reads CLAUDE_SS_SPEECH aloud in the voice Windows has set, one speaker at a time
# CLAUDE_SS_COLOR is the working screen's colour; CLAUDE_SS_IMAGE is 'default', 'none' or a picture's path.
# CLAUDE_SS_SESSIONS is the folder where every session says what it is doing; the working screen lists them.
# CLAUDE_SS_SWITCH is the shared On/Off file; while it says off, nothing is covered.
# The title is read from CLAUDE_SS_TITLE, the question from CLAUDE_SS_QUESTION. -TestSeconds and -Snapshot are for testing.
param(
    [ValidateSet('screensaver', 'gradient', 'sound', 'pick', 'speak')][string]$Mode = 'screensaver',
    [string]$Sound = '',
    [int]$IdleSeconds = 10,
    [int]$TestSeconds = 0,
    [string]$Snapshot = ''
)
$ErrorActionPreference = 'Stop'

if ($Mode -eq 'sound') {
    (New-Object System.Media.SoundPlayer $Sound).PlaySync()
    exit 0
}

if ($Mode -eq 'speak') {
    Add-Type -AssemblyName System.Speech
    # The mod stops this by leaving its read, so a line goes out four times a second.
    $turn = New-Object System.Threading.Mutex($false, 'FocusCurtainSpeech')
    $waited = 0
    $has = $false
    while (-not $has -and $waited -lt 240) {
        try { $has = $turn.WaitOne(250) } catch [System.Threading.AbandonedMutexException] { $has = $true }
        if (-not $has) { [Console]::WriteLine('w'); $waited++ }
    }
    if (-not $has) { exit 0 }
    # No voice is chosen here: the default one is the one set in Windows.
    $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $null = $voice.SpeakAsync([string]$env:CLAUDE_SS_SPEECH)
    $spoken = 0
    while ($voice.State -eq 'Speaking' -and $spoken -lt 2400) {
        Start-Sleep -Milliseconds 250
        [Console]::WriteLine('s')
        $spoken++
    }
    $voice.Dispose()
    $turn.ReleaseMutex()
    exit 0
}

if ($Mode -eq 'pick') {
    Add-Type -AssemblyName System.Windows.Forms
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    # An invisible topmost owner keeps the dialog in front of the Claude window.
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
    $owner.Show()
    $dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{
        Title = 'Picture for the question screen'
        Filter = 'Pictures|*.png;*.jpg;*.jpeg;*.bmp;*.gif'
    }
    if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::WriteLine($dialog.FileName) }
    $owner.Close()
    exit 0
}

$parentId = 0
try { $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId } catch {}

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class Overlay
{
    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);

    const string WaitingFlag = "ClaudeScreensaverWaiting";

    class Row { public string Title; public bool Done; public DateTime Since; }

    // One row per live session, read from the shared folder.
    static class Sessions
    {
        public static string Folder = "";
        public static string Icons = "";
        public static List<Row> Rows = new List<Row>();
        public static Image Working, Done;

        class Saved { public long Read; public string Named = ""; public string Generated = ""; }
        static Dictionary<string, Saved> names = new Dictionary<string, Saved>();
        static System.Web.Script.Serialization.JavaScriptSerializer json = new System.Web.Script.Serialization.JavaScriptSerializer();

        public static void LoadIcons()
        {
            try
            {
                Working = Image.FromFile(System.IO.Path.Combine(Icons, "status-working.png"));
                Done = Image.FromFile(System.IO.Path.Combine(Icons, "status-done.png"));
            }
            catch (Exception) { }
        }

        static string Text(Dictionary<string, object> d, string key)
        {
            object value;
            return d.TryGetValue(key, out value) && value != null ? value.ToString() : "";
        }

        // The chat's saved name. Only what was added since the last look is read.
        static string Name(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            Saved saved;
            if (!names.TryGetValue(path, out saved)) names[path] = saved = new Saved();
            try
            {
                string full = path.Replace('/', '\\');
                if (full.Length >= 248) full = @"\\?\" + full;
                using (System.IO.FileStream stream = new System.IO.FileStream(full, System.IO.FileMode.Open, System.IO.FileAccess.Read, System.IO.FileShare.ReadWrite | System.IO.FileShare.Delete))
                {
                    if (stream.Length < saved.Read) saved.Read = 0;
                    stream.Seek(saved.Read, System.IO.SeekOrigin.Begin);
                    System.IO.StreamReader reader = new System.IO.StreamReader(stream, System.Text.Encoding.UTF8);
                    string line;
                    while ((line = reader.ReadLine()) != null)
                    {
                        if (line.StartsWith("{\"type\":\"custom-title\"")) saved.Named = line;
                        else if (line.StartsWith("{\"type\":\"ai-title\"")) saved.Generated = line;
                    }
                    saved.Read = stream.Length;
                }
                if (saved.Named.Length > 0) return Text(json.Deserialize<Dictionary<string, object>>(saved.Named), "customTitle");
                if (saved.Generated.Length > 0) return Text(json.Deserialize<Dictionary<string, object>>(saved.Generated), "aiTitle");
            }
            catch (Exception) { }
            return "";
        }

        // True when the list differs from the one last read.
        public static bool Refresh()
        {
            List<Row> found = new List<Row>();
            try
            {
                if (Folder.Length > 0 && System.IO.Directory.Exists(Folder))
                    foreach (string file in System.IO.Directory.GetFiles(Folder, "*.json"))
                    {
                        try
                        {
                            // A session that stopped saying it is alive is gone.
                            if ((DateTime.UtcNow - System.IO.File.GetLastWriteTimeUtc(file)).TotalSeconds > 50) continue;
                            Dictionary<string, object> d = json.Deserialize<Dictionary<string, object>>(System.IO.File.ReadAllText(file));
                            Row row = new Row();
                            row.Title = Name(Text(d, "transcript"));
                            if (row.Title.Length == 0) row.Title = Text(d, "title");
                            row.Done = Text(d, "status") == "done";
                            row.Since = System.IO.File.GetCreationTimeUtc(file);
                            found.Add(row);
                        }
                        catch (Exception) { }
                    }
            }
            catch (Exception) { }
            found.Sort(delegate(Row a, Row b) { return a.Since.CompareTo(b.Since); });
            bool changed = found.Count != Rows.Count;
            for (int i = 0; !changed && i < found.Count; i++)
                changed = found[i].Title != Rows[i].Title || found[i].Done != Rows[i].Done;
            Rows = found;
            return changed;
        }
    }

    class Cover : Form
    {
        public string Title = "";
        public string Question = "";
        public bool Asking;
        // Seconds since this cover appeared.
        public float Age;
        // The picture behind a question, and the ink that reads on it.
        public static Image Backdrop;
        public static Color Plain = Color.FromArgb(30, 30, 30);
        public static bool LightPicture;
        static Color ink = Color.White;

        public Cover()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            ShowInTaskbar = false;
            TopMost = true;
            KeyPreview = true;
            BackColor = Color.Black;
            DoubleBuffered = true;
        }

        protected override CreateParams CreateParams
        {
            get { CreateParams p = base.CreateParams; p.ExStyle |= 0x80; return p; } // not in Alt+Tab
        }

        public static bool IsLight(Color c)
        {
            return 0.299 * c.R + 0.587 * c.G + 0.114 * c.B > 140;
        }

        // Reads the colour and picture the person chose. A bad value keeps the default.
        public static void Style(string colour, string picture)
        {
            try { if (!string.IsNullOrEmpty(colour)) Plain = ColorTranslator.FromHtml(colour); } catch (Exception) { }
            if (string.IsNullOrEmpty(picture) || !System.IO.File.Exists(picture)) return;
            try
            {
                Backdrop = Image.FromFile(picture);
                // The average of a tiny copy says which ink will read on it.
                using (Bitmap tiny = new Bitmap(Backdrop, 8, 8))
                {
                    int r = 0, gr = 0, b = 0;
                    for (int x = 0; x < 8; x++)
                        for (int y = 0; y < 8; y++) { Color c = tiny.GetPixel(x, y); r += c.R; gr += c.G; b += c.B; }
                    LightPicture = IsLight(Color.FromArgb(r / 64, gr / 64, b / 64));
                }
            }
            catch (Exception) { Backdrop = null; }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            Rectangle area = ClientRectangle;
            if (area.Width < 1 || area.Height < 1) return;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Plain);
            // Dark words on a light colour, white on a dark one.
            ink = IsLight(Plain) ? Color.FromArgb(30, 30, 30) : Color.White;
            if (Asking && Backdrop != null)
            {
                // Fills the screen, cropped at the edges rather than stretched.
                float scale = Math.Max(area.Width / (float)Backdrop.Width, area.Height / (float)Backdrop.Height);
                float w = Backdrop.Width * scale, h = Backdrop.Height * scale;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(Backdrop, (area.Width - w) / 2f, (area.Height - h) / 2f, w, h);
                ink = LightPicture ? Color.FromArgb(30, 30, 30) : Color.White;
            }
            float titleSize = Math.Max(24f, Math.Min(area.Width, area.Height) / 11f);
            if (!Asking)
            {
                // Working: every session with its state, or else this one's title.
                if (Sessions.Rows.Count > 0) { DrawSessions(g, area); return; }
                DrawFitted(g, Title, titleSize, new RectangleF(area.Width * 0.05f, 0, area.Width * 0.9f, area.Height), StringAlignment.Center);
                return;
            }
            // Waiting: title top left, a question mark top right, the question below.
            float line = area.Height * 0.186f;
            DrawFitted(g, Title, titleSize, new RectangleF(area.Width * 0.065f, line - titleSize, area.Width * 0.735f, titleSize * 2f), StringAlignment.Near);
            DrawFitted(g, "?", titleSize * 1.8f, new RectangleF(area.Width * 0.84f, line - titleSize * 1.8f, area.Width * 0.136f, titleSize * 3.6f), StringAlignment.Center);
            if (SystemInformation.UIEffectsEnabled)
                g.TranslateTransform(0, (1f - EaseOut((Age - 0.08f) / 0.35f)) * area.Height / 60f);
            DrawQuestion(g, area);
            g.ResetTransform();
        }

        // A clock for a session still working, a tick for one that finished.
        static void DrawSessions(Graphics g, Rectangle area)
        {
            int count = Sessions.Rows.Count;
            float size = Math.Max(20f, Math.Min(area.Width, area.Height) / 18f);
            // Many sessions get smaller rows, so all of them fit.
            float row = Math.Min(size * 2.5f, area.Height * 0.86f / count);
            size = row / 2.5f;
            float icon = size * 1.8f;
            float left = area.Width * 0.065f;
            float y = (area.Height - row * count) / 2f;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            foreach (Row session in Sessions.Rows)
            {
                Image picture = session.Done ? Sessions.Done : Sessions.Working;
                if (picture != null) g.DrawImage(picture, left, y + (row - icon) / 2f, icon, icon);
                float words = left + icon + size * 0.45f;
                DrawFitted(g, session.Title, size, new RectangleF(words, y, area.Width * 0.95f - words, row), StringAlignment.Near);
                y += row;
            }
        }

        // One line, with smaller type when the words are too wide for it.
        static void DrawFitted(Graphics g, string text, float size, RectangleF room, StringAlignment across)
        {
            using (StringFormat format = new StringFormat(StringFormat.GenericTypographic))
            using (Brush ink = new SolidBrush(Cover.ink))
            {
                format.Alignment = across;
                format.LineAlignment = StringAlignment.Center;
                format.FormatFlags = StringFormatFlags.NoWrap;
                format.Trimming = StringTrimming.EllipsisCharacter;
                Font font = Type.Regular(size);
                float wide = g.MeasureString(text, font, new PointF(0, 0), format).Width;
                if (wide > room.Width)
                {
                    font.Dispose();
                    font = Type.Regular(Math.Max(20f, size * room.Width / wide));
                }
                g.DrawString(text, font, ink, room, format);
                font.Dispose();
            }
        }

        // The first line is the question, bullet lines are its choices, and any
        // other line before them is detail, such as the command to be allowed.
        void DrawQuestion(Graphics g, Rectangle area)
        {
            RectangleF box = new RectangleF(area.Width * 0.065f, area.Height * 0.30f, area.Width * 0.735f, area.Height * 0.62f);
            float unit = Math.Min(area.Height / 1080f, area.Width / 1080f);

            List<string> choices = new List<string>();
            string head = "", detail = "";
            bool another = false;
            foreach (string raw in Question.Split('\n'))
            {
                string text = raw.Trim();
                if (text.Length == 0) continue;
                if (head.Length == 0) head = text;
                else if (text.StartsWith("\u2022")) { if (!another) choices.Add(text.Substring(1).Trim()); }
                // Only the first question is shown.
                else if (choices.Count > 0 || another) another = true;
                else detail = detail.Length == 0 ? text : detail + "\n" + text;
            }

            float left = box.X;
            float width = box.Width;
            float top = box.Y + 70f * unit;
            float room = box.Height - 120f * unit;

            using (StringFormat format = new StringFormat(StringFormat.GenericTypographic))
            using (Brush ink = new SolidBrush(Cover.ink))
            {
                format.FormatFlags = StringFormatFlags.LineLimit;
                format.Trimming = StringTrimming.EllipsisWord;

                // Smaller type for long text, down to a size still easy to read.
                float size = 40f * unit, floor = 26f * unit;
                float line, headNeed, detailNeed, choicesNeed;
                while (true)
                {
                    using (Font font = Type.Regular(size))
                    {
                        line = font.GetHeight(g);
                        headNeed = Measure(g, head, font, width, format);
                        detailNeed = detail.Length > 0 ? Measure(g, detail, font, width, format) + 24f * unit : 0;
                        choicesNeed = choices.Count > 0 ? 36f * unit : 0;
                        foreach (string choice in choices)
                            choicesNeed += Math.Min(Measure(g, choice, font, width, format), line * 2f + 2) + 14f * unit;
                    }
                    if (headNeed + detailNeed + choicesNeed <= room || size <= floor) break;
                    size = Math.Max(floor, size - 2f * unit);
                }

                using (Font font = Type.Regular(size))
                {
                    // The question gives up room first, so the choices stay.
                    float headRoom = Math.Max(line * 2f, room - choicesNeed - Math.Min(detailNeed, line * 2f));
                    float headHeight = Math.Min(headNeed, WholeLines(headRoom, line));
                    g.DrawString(head, font, ink, new RectangleF(left, top, width, headHeight + 1), format);
                    float y = top + headHeight;

                    if (detail.Length > 0)
                    {
                        y += 24f * unit;
                        float height = Math.Min(detailNeed - 24f * unit, WholeLines(top + room - y - choicesNeed, line));
                        if (height > 0)
                        {
                            g.DrawString(detail, font, ink, new RectangleF(left, y, width, height + 1), format);
                            y += height;
                        }
                    }

                    if (choices.Count > 0) y += 36f * unit;
                    foreach (string choice in choices)
                    {
                        float height = Math.Min(Measure(g, choice, font, width, format), line * 2f + 2);
                        if (y + height > box.Bottom - 20f * unit) break;
                        g.DrawString(choice, font, ink, new RectangleF(left, y, width, height + 1), format);
                        y += height + 14f * unit;
                    }
                }
            }
        }

        static float Measure(Graphics g, string text, Font font, float width, StringFormat format)
        {
            return (float)Math.Ceiling(g.MeasureString(text, font, new SizeF(width, 100000f), format).Height);
        }

        static float WholeLines(float room, float line)
        {
            return Math.Max(0f, (float)Math.Floor(room / line) * line);
        }
    }

    // Inter, from the mod's fonts folder or this PC; Segoe UI without it.
    static class Type
    {
        static System.Drawing.Text.PrivateFontCollection own = new System.Drawing.Text.PrivateFontCollection();

        public static void Load(string folder)
        {
            if (!System.IO.Directory.Exists(folder)) return;
            foreach (string file in System.IO.Directory.GetFiles(folder, "*.ttf")) own.AddFontFile(file);
        }

        public static Font Regular(float size)
        {
            size = Math.Max(8f, size);
            foreach (FontFamily family in own.Families)
                if (family.Name == "Inter") return new Font(family, size, FontStyle.Regular, GraphicsUnit.Pixel);
            Font font = new Font("Inter", size, GraphicsUnit.Pixel);
            if (font.Name == "Inter") return font;
            font.Dispose();
            return new Font("Segoe UI", size, GraphicsUnit.Pixel);
        }
    }

    // Close to cubic-bezier(0.23, 1, 0.32, 1): starts fast, lands softly.
    static float EaseOut(float t)
    {
        float left = 1f - Math.Max(0f, Math.Min(1f, t));
        return 1f - left * left * left * left * left;
    }

    static Stopwatch shownFor = new Stopwatch();

    static List<Cover> covers = new List<Cover>();
    static IntPtr previous = IntPtr.Zero;
    static uint inputAtShow;
    static bool dismissed;

    static uint LastInput()
    {
        LASTINPUTINFO info = new LASTINPUTINFO();
        info.cbSize = (uint)Marshal.SizeOf(info);
        GetLastInputInfo(ref info);
        return info.dwTime;
    }

    static double IdleSecondsNow()
    {
        return unchecked((uint)Environment.TickCount - LastInput()) / 1000.0;
    }

    static void Show(string title, string question, bool gradient, string snapshot)
    {
        previous = GetForegroundWindow();
        dismissed = false;
        // Monitors are read at every show, so one plugged in later is covered too.
        foreach (Screen screen in Screen.AllScreens)
        {
            Cover cover = new Cover();
            cover.Title = title;
            cover.Question = question;
            cover.Asking = gradient;
            cover.Bounds = screen.Bounds;
            cover.Opacity = 0;
            cover.KeyDown += delegate { dismissed = true; };
            cover.MouseDown += delegate { dismissed = true; };
            cover.Show();
            cover.Bounds = screen.Bounds;
            SetWindowPos(cover.Handle, new IntPtr(-1), screen.Bounds.X, screen.Bounds.Y, screen.Bounds.Width, screen.Bounds.Height, 0x40);
            cover.Update();
            covers.Add(cover);
            Console.WriteLine("covered " + screen.DeviceName + " " + cover.Bounds);
        }
        // Windows may refuse this; the overlay still shows and still hides on input.
        if (covers.Count > 0) { covers[0].Activate(); SetForegroundWindow(covers[0].Handle); }
        shownFor.Restart();
        Cursor.Hide();
        inputAtShow = LastInput();
        if (snapshot.Length > 0 && covers.Count > 0)
        {
            covers[0].Age = 1f;
            using (Bitmap image = new Bitmap(covers[0].Width, covers[0].Height))
            {
                covers[0].DrawToBitmap(image, new Rectangle(0, 0, image.Width, image.Height));
                image.Save(snapshot, ImageFormat.Png);
            }
        }
    }

    // Held by the one session whose working screen is up, so they never stack.
    static Mutex screen = new Mutex(false, "FocusCurtainScreen");
    static bool holding;

    static bool Take()
    {
        if (holding) return true;
        try { holding = screen.WaitOne(0); }
        catch (AbandonedMutexException) { holding = true; }
        return holding;
    }

    static bool IsOff(string file)
    {
        try { return file.Length > 0 && System.IO.File.ReadAllText(file).Contains("\"isOn\":false"); }
        catch (Exception) { return false; }
    }

    // True while any session has a question screen running.
    static bool SomeoneAsks()
    {
        EventWaitHandle flag;
        if (!EventWaitHandle.TryOpenExisting(WaitingFlag, out flag)) return false;
        flag.Dispose();
        return true;
    }

    static void Hide()
    {
        if (holding) { screen.ReleaseMutex(); holding = false; }
        bool held = false;
        IntPtr front = GetForegroundWindow();
        foreach (Cover cover in covers) { if (cover.Handle == front) held = true; }
        foreach (Cover cover in covers) { cover.Close(); cover.Dispose(); }
        covers.Clear();
        Cursor.Show();
        if (held && previous != IntPtr.Zero) SetForegroundWindow(previous);
        Console.WriteLine("hidden");
    }

    public static void Run(string mode, string title, string question, int idleSeconds, int parentId, int testSeconds, string snapshot, string fonts, string colour, string picture, string sessions, string icons, string switchFile)
    {
        long asked = -1000;
        bool off = false;
        Type.Load(fonts);
        Sessions.Folder = sessions ?? "";
        Sessions.Icons = icons;
        Sessions.LoadIcons();
        long looked = 0;
        // The picture is for the question screen only.
        Cover.Style(colour, mode == "gradient" ? picture : "");
        if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
        bool gradient = mode == "gradient";
        EventWaitHandle waiting = gradient ? new EventWaitHandle(false, EventResetMode.ManualReset, WaitingFlag) : null;
        Process parent = null;
        try { if (parentId > 0) parent = Process.GetProcessById(parentId); } catch (ArgumentException) { return; }

        Stopwatch clock = Stopwatch.StartNew();
        bool first = true;
        long beat = 0;
        long painted = 0;
        ApplicationContext context = new ApplicationContext();
        System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        timer.Interval = 15;
        timer.Tick += delegate
        {
            double seconds = clock.Elapsed.TotalSeconds;
            if ((testSeconds > 0 && seconds >= testSeconds) || (parent != null && parent.HasExited))
            {
                if (covers.Count > 0) Hide();
                context.ExitThread();
                return;
            }
            // The mod reads these lines, and stops this process by leaving the read.
            // "p N" is how close the curtain is to dropping, 0 to 100.
            if (clock.ElapsedMilliseconds - beat >= 250)
            {
                beat = clock.ElapsedMilliseconds;
                double waited = gradient ? IdleSecondsNow() : Math.Min(IdleSecondsNow(), seconds);
                int percent = covers.Count > 0 ? 100 : (int)Math.Min(100.0, 100.0 * waited / Math.Max(1, idleSeconds));
                Console.WriteLine("p " + percent);
            }

            // Off pressed in any session takes the screen down here too.
            if (clock.ElapsedMilliseconds - asked >= 250)
            {
                asked = clock.ElapsedMilliseconds;
                off = IsOff(switchFile ?? "");
            }
            // A question from any session outranks every working screen.
            if (!gradient && SomeoneAsks())
            {
                if (covers.Count > 0) Hide();
                return;
            }
            if (off)
            {
                if (covers.Count > 0) Hide();
                return;
            }

            if (covers.Count > 0)
            {
                if (dismissed || LastInput() != inputAtShow) { Hide(); return; }
                // Fades in; leaving is instant, because the person asked for it.
                float age = (float)shownFor.Elapsed.TotalSeconds;
                double opacity = EaseOut(age / (gradient ? 0.3f : 0.4f));
                // Only the question moves, and only as it arrives.
                bool repaint = gradient && age < 0.6f && clock.ElapsedMilliseconds - painted >= 30;
                if (repaint) painted = clock.ElapsedMilliseconds;
                // The list is read again while it is on screen.
                if (!gradient && clock.ElapsedMilliseconds - looked >= 1000)
                {
                    looked = clock.ElapsedMilliseconds;
                    if (Sessions.Refresh()) foreach (Cover cover in covers) cover.Invalidate();
                }
                foreach (Cover cover in covers)
                {
                    if (cover.Opacity < 1.0) cover.Opacity = opacity;
                    if (!repaint) continue;
                    cover.Age = age;
                    cover.Invalidate();
                }
                return;
            }

            bool atOnce = gradient && first;
            bool due = atOnce || (IdleSecondsNow() >= idleSeconds && (gradient || seconds >= idleSeconds));
            if (!due) return;
            if (!gradient)
            {
                if (!Take()) return;
                Sessions.Refresh();
            }
            first = false;
            Show(title, question, gradient, snapshot);
        };
        timer.Start();
        Application.Run(context);
        if (waiting != null) waiting.Dispose();
    }
}
'@

$title = $env:CLAUDE_SS_TITLE
if (-not $title) { $title = 'Claude' }
$question = [string]$env:CLAUDE_SS_QUESTION

# The chat's name is saved in its history file, one line each time it changes.
# A name the person or app set wins over a generated one; the last one counts.
$history = [string]$env:CLAUDE_SS_TRANSCRIPT
if ($history) {
    try {
        $full = [IO.Path]::GetFullPath($history.Replace('/', [IO.Path]::DirectorySeparatorChar))
    } catch { $full = $history }
    try {
        # The prefix lets a path longer than 260 characters open.
        if ($full.Length -ge 248) { $full = ([string][char]92 * 2) + '?' + [char]92 + $history.Replace('/', [IO.Path]::DirectorySeparatorChar) }
        $stream = New-Object IO.FileStream($full, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
        $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)
        $named = ''
        $generated = ''
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line.StartsWith('{"type":"custom-title"')) { $named = $line }
            elseif ($line.StartsWith('{"type":"ai-title"')) { $generated = $line }
        }
        $reader.Close()
        $found = if ($named) { ($named | ConvertFrom-Json).customTitle } elseif ($generated) { ($generated | ConvertFrom-Json).aiTitle }
        if ($found) { $title = [string]$found }
    } catch {}
}
if ($env:CLAUDE_SS_SHOWTITLE) { [Console]::WriteLine('title ' + $title) }
$picture = [string]$env:CLAUDE_SS_IMAGE
if (-not $picture -or $picture -eq 'default') { $picture = Join-Path $PSScriptRoot ('..' + [IO.Path]::DirectorySeparatorChar + 'assets' + [IO.Path]::DirectorySeparatorChar + 'question-background.png') }
elseif ($picture -eq 'none') { $picture = '' }

[Overlay]::Run($Mode, $title, $question, $IdleSeconds, $parentId, $TestSeconds, $Snapshot, (Join-Path $PSScriptRoot '..\fonts'), $env:CLAUDE_SS_COLOR, $picture, [string]$env:CLAUDE_SS_SESSIONS, (Join-Path $PSScriptRoot '..\assets'), [string]$env:CLAUDE_SS_SWITCH)
