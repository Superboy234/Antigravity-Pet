using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Numerics;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Graphics.Effects;
using Windows.UI.Composition;
using Windows.UI.Composition.Desktop;

namespace GeminiPetDcomp {
  // Pure-GPU Windows.UI.Composition HostBackdropBrush + Saturation + GaussianBlur underlay.
  // Zero screen readback, zero CPU pixel loops. Dragged windows and underlays move in one BeginDeferWindowPos batch.
  // Build: scripts/build-dcomp.ps1
  [ComImport, Guid("29E691FA-4567-4DCA-B319-D0F207EB6807"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ICompositorDesktopInterop {
    void CreateDesktopWindowTarget(IntPtr hwndTarget, [MarshalAs(UnmanagedType.Bool)] bool isTopmost, out IntPtr result);
    void EnsureOnThread(uint threadId);
  }

  [ComImport, Guid("2FC57384-A068-44D7-A331-30982FCF7177"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IGraphicsEffectD2D1Interop {
    void GetEffectId(out Guid id);
    void GetNamedPropertyMapping([MarshalAs(UnmanagedType.LPWStr)] string name, out uint index, out uint mapping);
    void GetPropertyCount(out uint count);
    void GetProperty(uint index, out IntPtr value);
    void GetSource(uint index, out IntPtr source);
    void GetSourceCount(out uint count);
  }

  [ComImport, Guid("629BDBC8-D932-4FF4-96B9-8D96C5C1E858"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
  interface IPropertyValueStaticsNative {
    IntPtr CreateEmpty();
    IntPtr CreateUInt8(byte value);
    IntPtr CreateInt16(short value);
    IntPtr CreateUInt16(ushort value);
    IntPtr CreateInt32(int value);
    IntPtr CreateUInt32(uint value);
    IntPtr CreateInt64(long value);
    IntPtr CreateUInt64(ulong value);
    IntPtr CreateSingle(float value);
  }

  static class WinRtProp {
    static Guid IID_IPropertyValueStatics = new Guid("629BDBC8-D932-4FF4-96B9-8D96C5C1E858");
    static Guid IID_IPropertyValue = new Guid("4BD682DD-7554-40E9-9A9B-82654EDE7E62");
    static IPropertyValueStaticsNative _statics;

    [DllImport("combase.dll", CharSet = CharSet.Unicode)] static extern int WindowsCreateString(string src, uint len, out IntPtr hstring);
    [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr hstring);
    [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr activatableClassId, ref Guid iid, out IntPtr factory);

    static IPropertyValueStaticsNative Statics() {
      if (_statics != null) return _statics;
      const string cls = "Windows.Foundation.PropertyValue";
      IntPtr hs;
      Marshal.ThrowExceptionForHR(WindowsCreateString(cls, (uint)cls.Length, out hs));
      try {
        IntPtr fPtr;
        Marshal.ThrowExceptionForHR(RoGetActivationFactory(hs, ref IID_IPropertyValueStatics, out fPtr));
        _statics = (IPropertyValueStaticsNative)Marshal.GetObjectForIUnknown(fPtr);
        Marshal.Release(fPtr);
      } finally {
        WindowsDeleteString(hs);
      }
      return _statics;
    }

    static IntPtr ToIPropertyValue(IntPtr insp) {
      IntPtr pv;
      int hr = Marshal.QueryInterface(insp, ref IID_IPropertyValue, out pv);
      Marshal.Release(insp);
      Marshal.ThrowExceptionForHR(hr);
      return pv;
    }

    public static IntPtr Single(float v) { return ToIPropertyValue(Statics().CreateSingle(v)); }
    public static IntPtr UInt32(uint v) { return ToIPropertyValue(Statics().CreateUInt32(v)); }
  }

  class GaussianBlurEffect : IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectD2D1Interop {
    static readonly Guid CLSID_D2D1GaussianBlur = new Guid("1feb6d69-2fe6-4ac9-8c58-1d7f93e7a6a5");
    static Guid IID_IGraphicsEffectSource = new Guid("2D8F9DDC-4339-4EB9-9216-F9DEB75658A2");
    public string Name { get; set; }
    public float BlurAmount { get; set; }
    public uint Optimization { get; set; }
    public uint BorderMode { get; set; }
    public IGraphicsEffectSource Source { get; set; }
    public GaussianBlurEffect() { Name = "Blur"; BlurAmount = 12f; Optimization = 1; BorderMode = 1; }
    public void GetEffectId(out Guid id) { id = CLSID_D2D1GaussianBlur; }
    public void GetNamedPropertyMapping(string name, out uint index, out uint mapping) {
      if (name == "BlurAmount") { index = 0; mapping = 1; return; }
      index = 0; mapping = 0;
    }
    public void GetPropertyCount(out uint count) { count = 3; }
    public void GetProperty(uint index, out IntPtr value) {
      if (index == 0) value = WinRtProp.Single(BlurAmount);
      else if (index == 1) value = WinRtProp.UInt32(Optimization);
      else value = WinRtProp.UInt32(BorderMode);
    }
    public void GetSource(uint index, out IntPtr source) {
      if (index == 0 && Source != null) {
        IntPtr unk = Marshal.GetIUnknownForObject(Source);
        int hr = Marshal.QueryInterface(unk, ref IID_IGraphicsEffectSource, out source);
        Marshal.Release(unk);
        Marshal.ThrowExceptionForHR(hr);
      } else {
        source = IntPtr.Zero;
      }
    }
    public void GetSourceCount(out uint count) { count = 1; }
  }

  class SaturationEffect : IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectD2D1Interop {
    static readonly Guid CLSID_D2D1Saturation = new Guid("5cb2d9cf-327d-459f-a0ce-40c0b2086bf7");
    static Guid IID_IGraphicsEffectSource = new Guid("2D8F9DDC-4339-4EB9-9216-F9DEB75658A2");
    public string Name { get; set; }
    public float Saturation { get; set; }
    public IGraphicsEffectSource Source { get; set; }
    public SaturationEffect() { Name = "Saturation"; Saturation = 1.26f; }
    public void GetEffectId(out Guid id) { id = CLSID_D2D1Saturation; }
    public void GetNamedPropertyMapping(string name, out uint index, out uint mapping) {
      if (name == "Saturation") { index = 0; mapping = 1; return; }
      index = 0; mapping = 0;
    }
    public void GetPropertyCount(out uint count) { count = 1; }
    public void GetProperty(uint index, out IntPtr value) { value = WinRtProp.Single(Saturation); }
    public void GetSource(uint index, out IntPtr source) {
      if (index == 0 && Source != null) {
        IntPtr unk = Marshal.GetIUnknownForObject(Source);
        int hr = Marshal.QueryInterface(unk, ref IID_IGraphicsEffectSource, out source);
        Marshal.Release(unk);
        Marshal.ThrowExceptionForHR(hr);
      } else {
        source = IntPtr.Zero;
      }
    }
    public void GetSourceCount(out uint count) { count = 1; }
  }

  sealed class UnderlaySlot {
    public string Key;
    public IntPtr Hwnd;
    public DesktopWindowTarget Target;
    public SpriteVisual Visual;
    public CompositionRoundedRectangleGeometry Geometry;
    public int X, Y, W, H;
    public float Radius;
    public int SigmaKey; // sigma * 10
    public bool Visible;
    public IntPtr OwnerHwnd;
  }

  static class Program {
    [StructLayout(LayoutKind.Sequential)] struct DispatcherQueueOptions { public int dwSize, threadType, apartmentType; }
    [StructLayout(LayoutKind.Sequential)] struct MARGINS { public int Left, Right, Top, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct WNDCLASSEX {
      public uint cbSize, style;
      public IntPtr lpfnWndProc;
      public int cbClsExtra, cbWndExtra;
      public IntPtr hInstance, hIcon, hCursor, hbrBackground;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpszMenuName;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName;
      public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG {
      public IntPtr hwnd;
      public uint message;
      public IntPtr wParam, lParam;
      public uint time;
      public int ptX, ptY;
    }

    delegate IntPtr WndProcDelegate(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    static WndProcDelegate _wndProc;

    [DllImport("CoreMessaging.dll")] static extern int CreateDispatcherQueueController(DispatcherQueueOptions options, out IntPtr controller);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern ushort RegisterClassExW(ref WNDCLASSEX wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowExW(
      uint exStyle, string className, string windowName, uint style,
      int x, int y, int width, int height,
      IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr BeginDeferWindowPos(int nNumWindows);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr DeferWindowPos(IntPtr hWinPosInfo, IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll", SetLastError = true)] static extern bool EndDeferWindowPos(IntPtr hWinPosInfo);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr hwnd, IntPtr nIDEvent, uint uElapse, IntPtr lpTimerFunc);
    [DllImport("user32.dll")] static extern bool KillTimer(IntPtr hwnd, IntPtr uIDEvent);
    [DllImport("user32.dll")] static extern int GetMessageW(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG msg);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int exitCode);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int awareness);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    const uint WS_POPUP = 0x80000000;
    const uint WS_EX_NOREDIRECTIONBITMAP = 0x00200000;
    const uint WS_EX_TRANSPARENT = 0x00000020;
    const uint WS_EX_NOACTIVATE = 0x08000000;
    const uint WS_EX_TOOLWINDOW = 0x00000080;
    const uint WS_EX_TOPMOST = 0x00000008;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_SHOWWINDOW = 0x0040;
    const uint GW_HWNDPREV = 3;
    const int SW_HIDE = 0;
    const int SW_SHOWNOACTIVATE = 4;
    const uint WM_TIMER = 0x0113;
    const uint WM_APP_DRAIN = 0x8001;
    const uint WM_APP_QUIT = 0x8002;
    const uint WM_NCHITTEST = 0x0084;
    const uint WM_MOUSEACTIVATE = 0x0021;
    static readonly IntPtr HTTRANSPARENT = new IntPtr(-1);
    static readonly IntPtr MA_NOACTIVATE = new IntPtr(3);
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    static readonly IntPtr TIMER_ZORDER = new IntPtr(1);
    const uint ZORDER_CHECK_INTERVAL_MS = 250; // Low-frequency lightweight guard only while slots are visible.
    const uint SYNCHRONIZE = 0x00100000;
    const float DEFAULT_SATURATION = 1.26f;

    static readonly ConcurrentQueue<string> _queue = new ConcurrentQueue<string>();
    static readonly Dictionary<string, UnderlaySlot> _slots = new Dictionary<string, UnderlaySlot>(StringComparer.Ordinal);
    static readonly Dictionary<int, CompositionBrush> _brushes = new Dictionary<int, CompositionBrush>();

    static Compositor _compositor;
    static ICompositorDesktopInterop _interop;
    static CompositionBackdropBrush _hostBackdrop;
    static bool _saturationSupported = true;
    static IntPtr _hInst;
    static IntPtr _msgHwnd;
    static bool _timerActive;
    static long _moveCount;

    static CompositionBrush GetGlassBrush(int sigmaKey) {
      int clamped = Math.Max(0, Math.Min(600, sigmaKey));
      CompositionBrush existing;
      if (_brushes.TryGetValue(clamped, out existing)) return existing;
      if (_hostBackdrop == null) _hostBackdrop = _compositor.CreateHostBackdropBrush();

      float sigma = clamped / 10f;
      CompositionBrush brush = null;
      if (clamped == 0) {
        if (_saturationSupported) {
          try {
            var sat = new SaturationEffect {
              Name = "Saturation",
              Saturation = DEFAULT_SATURATION,
              Source = new CompositionEffectSourceParameter("Source")
            };
            var factory = _compositor.CreateEffectFactory(sat);
            var effectBrush = factory.CreateBrush();
            effectBrush.SetSourceParameter("Source", _hostBackdrop);
            brush = effectBrush;
          } catch {
            _saturationSupported = false;
            brush = _hostBackdrop;
          }
        } else {
          brush = _hostBackdrop;
        }
      } else {
        if (_saturationSupported) {
          try {
            var sat = new SaturationEffect {
              Name = "Saturation",
              Saturation = DEFAULT_SATURATION,
              Source = new CompositionEffectSourceParameter("Source")
            };
            var blur = new GaussianBlurEffect {
              Name = "Blur",
              BlurAmount = sigma,
              Optimization = 1,
              BorderMode = 1,
              Source = sat
            };
            var factory = _compositor.CreateEffectFactory(blur);
            var effectBrush = factory.CreateBrush();
            effectBrush.SetSourceParameter("Source", _hostBackdrop);
            brush = effectBrush;
          } catch {
            _saturationSupported = false;
            brush = null;
          }
        }
        if (brush == null) {
          var blur = new GaussianBlurEffect {
            Name = "Blur",
            BlurAmount = sigma,
            Optimization = 1,
            BorderMode = 1,
            Source = new CompositionEffectSourceParameter("Source")
          };
          var factory = _compositor.CreateEffectFactory(blur);
          var effectBrush = factory.CreateBrush();
          effectBrush.SetSourceParameter("Source", _hostBackdrop);
          brush = effectBrush;
        }
      }
      _brushes[clamped] = brush;
      return brush;
    }

    static bool IsOwnManagedHwnd(IntPtr h) {
      if (h == IntPtr.Zero) return false;
      if (h == _msgHwnd) return true;
      foreach (var s in _slots.Values) {
        if (s.Hwnd == h) return true;
      }
      return false;
    }

    static bool IsOwnerAbove(IntPtr uHwnd, IntPtr ownerHwnd) {
      if (ownerHwnd == IntPtr.Zero || !IsWindow(ownerHwnd)) return true;
      IntPtr cur = GetWindow(uHwnd, GW_HWNDPREV);
      int steps = 0;
      while (cur != IntPtr.Zero && steps < 24) {
        if (cur == ownerHwnd) return true;
        if (IsWindowVisible(cur) && !IsOwnManagedHwnd(cur)) return false;
        cur = GetWindow(cur, GW_HWNDPREV);
        steps++;
      }
      return false;
    }

    static void SyncZOrderTimer() {
      bool anyVisible = false;
      foreach (var s in _slots.Values) {
        if (s.Visible) { anyVisible = true; break; }
      }
      if (anyVisible && !_timerActive && _msgHwnd != IntPtr.Zero) {
        SetTimer(_msgHwnd, TIMER_ZORDER, ZORDER_CHECK_INTERVAL_MS, IntPtr.Zero);
        _timerActive = true;
      } else if (!anyVisible && _timerActive && _msgHwnd != IntPtr.Zero) {
        KillTimer(_msgHwnd, TIMER_ZORDER);
        _timerActive = false;
      }
    }

    static void GuardVisibleZOrder() {
      bool anyVisible = false;
      foreach (var s in _slots.Values) {
        if (!s.Visible || s.Hwnd == IntPtr.Zero || !IsWindow(s.Hwnd)) continue;
        anyVisible = true;
        if (s.OwnerHwnd != IntPtr.Zero && IsWindow(s.OwnerHwnd) && IsWindowVisible(s.OwnerHwnd) && !IsOwnerAbove(s.Hwnd, s.OwnerHwnd)) {
          bool placed = SetWindowPos(s.Hwnd, s.OwnerHwnd, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          if (!placed || !IsOwnerAbove(s.Hwnd, s.OwnerHwnd)) {
            Console.WriteLine("RAISE " + s.Key + " " + s.OwnerHwnd.ToInt64().ToString(CultureInfo.InvariantCulture));
            Console.Out.Flush();
          }
        }
      }
      if (!anyVisible) SyncZOrderTimer();
    }

    static UnderlaySlot EnsureSlot(string key, int x, int y, int w, int h, float r, int sigmaKey) {
      UnderlaySlot slot;
      if (_slots.TryGetValue(key, out slot) && slot.Hwnd != IntPtr.Zero && IsWindow(slot.Hwnd)) {
        return slot;
      }

      IntPtr uHwnd = CreateWindowExW(
        WS_EX_NOREDIRECTIONBITMAP | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        "GeminiPetDcompUnderlayClass", "", WS_POPUP,
        x, y, Math.Max(1, w), Math.Max(1, h),
        IntPtr.Zero, IntPtr.Zero, _hInst, IntPtr.Zero);
      if (uHwnd == IntPtr.Zero) return null;

      int useHost = 1;
      DwmSetWindowAttribute(uHwnd, 17, ref useHost, sizeof(int)); // DWMWA_USE_HOSTBACKDROPBRUSH
      int noRound = 1;
      DwmSetWindowAttribute(uHwnd, 33, ref noRound, sizeof(int)); // DWMWCP_DONOTROUND
      var margins = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
      DwmExtendFrameIntoClientArea(uHwnd, ref margins);

      IntPtr targetPtr;
      _interop.CreateDesktopWindowTarget(uHwnd, true, out targetPtr);
      var target = (DesktopWindowTarget)Marshal.GetObjectForIUnknown(targetPtr);
      Marshal.Release(targetPtr);

      float fw = Math.Max(1, w), fh = Math.Max(1, h);
      float fr = Math.Max(0f, Math.Min(r, Math.Min(fw, fh) * 0.5f));
      var geom = _compositor.CreateRoundedRectangleGeometry();
      geom.Size = new Vector2(fw, fh);
      geom.CornerRadius = new Vector2(fr, fr);

      var visual = _compositor.CreateSpriteVisual();
      visual.Size = new Vector2(fw, fh);
      visual.Clip = _compositor.CreateGeometricClip(geom);
      visual.Brush = GetGlassBrush(sigmaKey);
      target.Root = visual;

      slot = new UnderlaySlot {
        Key = key,
        Hwnd = uHwnd,
        Target = target,
        Visual = visual,
        Geometry = geom,
        X = x, Y = y, W = w, H = h,
        Radius = fr,
        SigmaKey = sigmaKey,
        Visible = false,
        OwnerHwnd = IntPtr.Zero
      };
      _slots[key] = slot;
      return slot;
    }

    static void DisposeSlot(string key) {
      UnderlaySlot slot;
      if (!_slots.TryGetValue(key, out slot)) return;
      _slots.Remove(key);
      try { if (slot.Target != null) slot.Target.Dispose(); } catch { }
      try { if (slot.Hwnd != IntPtr.Zero && IsWindow(slot.Hwnd)) DestroyWindow(slot.Hwnd); } catch { }
    }

    static void MovePrefixAtomic(string prefix, int dx, int dy) {
      if (dx == 0 && dy == 0) return;
      var targets = new List<UnderlaySlot>();
      foreach (var kv in _slots) {
        var s = kv.Value;
        if (kv.Key.StartsWith(prefix, StringComparison.Ordinal) && s.Visible && s.Hwnd != IntPtr.Zero && IsWindow(s.Hwnd)) {
          s.X += dx;
          s.Y += dy;
          targets.Add(s);
        }
      }
      if (targets.Count == 0) return;
      _moveCount++;
      IntPtr hdwp = BeginDeferWindowPos(targets.Count);
      if (hdwp != IntPtr.Zero) {
        for (int i = 0; i < targets.Count; i++) {
          var s = targets[i];
          hdwp = DeferWindowPos(hdwp, s.Hwnd, IntPtr.Zero, s.X, s.Y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
          if (hdwp == IntPtr.Zero) break;
        }
      }
      if (hdwp != IntPtr.Zero) {
        EndDeferWindowPos(hdwp);
      } else {
        for (int i = 0; i < targets.Count; i++) {
          var s = targets[i];
          SetWindowPos(s.Hwnd, IntPtr.Zero, s.X, s.Y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
      }
    }

    sealed class GroupMove { public string Prefix; public IntPtr Owner; public int X, Y, Dx, Dy; }

    static List<GroupMove> _pendingGroup;

    // MOVE_GROUP (<prefix> <ownerHwnd> <x> <y> <dx> <dy>)+
    static List<GroupMove> ParseGroup(string line) {
      if (line == null || !line.StartsWith("MOVE_GROUP ", StringComparison.Ordinal)) return null;
      var p = line.Trim().Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
      if (p.Length < 7 || (p.Length - 1) % 6 != 0) return null;
      var group = new List<GroupMove>();
      for (int i = 1; i < p.Length; i += 6) {
        long owner; int x, y, dx, dy;
        if (!long.TryParse(p[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out owner) ||
            !int.TryParse(p[i + 2], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) ||
            !int.TryParse(p[i + 3], NumberStyles.Integer, CultureInfo.InvariantCulture, out y) ||
            !int.TryParse(p[i + 4], NumberStyles.Integer, CultureInfo.InvariantCulture, out dx) ||
            !int.TryParse(p[i + 5], NumberStyles.Integer, CultureInfo.InvariantCulture, out dy)) return null;
        group.Add(new GroupMove { Prefix = p[i], Owner = new IntPtr(owner), X = x, Y = y, Dx = dx, Dy = dy });
      }
      return group;
    }

    static void QueueGroup(List<GroupMove> next) {
      if (_pendingGroup != null) {
        foreach (var n in next) {
          var old = _pendingGroup.Find(g => g.Prefix == n.Prefix && g.Owner == n.Owner);
          if (old == null) { _pendingGroup.Add(n); continue; }
          old.X = n.X; old.Y = n.Y; old.Dx += n.Dx; old.Dy += n.Dy;
        }
      } else _pendingGroup = next;
    }

    // The windows and their underlays change place in one batch, so every composed frame shows them together.
    static void FlushGroup() {
      var group = _pendingGroup;
      if (group == null) return;
      _pendingGroup = null;
      try { MoveGroup(group); } finally {
        Console.WriteLine("MOVED");
        Console.Out.Flush();
      }
    }

    static void MoveGroup(List<GroupMove> group) {
      var hwnds = new List<IntPtr>();
      var points = new List<int>();
      foreach (var g in group) {
        if (IsWindow(g.Owner)) { hwnds.Add(g.Owner); points.Add(g.X); points.Add(g.Y); }
        foreach (var kv in _slots) {
          var s = kv.Value;
          if (!s.Visible || !kv.Key.StartsWith(g.Prefix, StringComparison.Ordinal) || !IsWindow(s.Hwnd)) continue;
          s.X += g.Dx; s.Y += g.Dy;
          hwnds.Add(s.Hwnd); points.Add(s.X); points.Add(s.Y);
        }
      }
      if (hwnds.Count == 0) return;
      _moveCount++;
      const uint flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
      IntPtr hdwp = BeginDeferWindowPos(hwnds.Count);
      for (int i = 0; i < hwnds.Count && hdwp != IntPtr.Zero; i++)
        hdwp = DeferWindowPos(hdwp, hwnds[i], IntPtr.Zero, points[i * 2], points[i * 2 + 1], 0, 0, flags);
      if (hdwp != IntPtr.Zero && EndDeferWindowPos(hdwp)) return;
      for (int i = 0; i < hwnds.Count; i++)
        SetWindowPos(hwnds[i], IntPtr.Zero, points[i * 2], points[i * 2 + 1], 0, 0, flags);
    }

    static void HandleCommand(string line) {
      if (string.IsNullOrWhiteSpace(line)) return;
      var parts = line.Trim().Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
      if (parts.Length == 0) return;
      string op = parts[0];

      if (op == "QUIT") {
        PostQuitMessage(0);
        return;
      }

      if (op == "STATUS") {
        Console.WriteLine(
          "STATUS engine=dcomp saturation=" + (_saturationSupported ? "1" : "0") +
          " slots=" + _slots.Count +
          " brushes=" + _brushes.Count +
          " moves=" + _moveCount);
        Console.Out.Flush();
        return;
      }

      // MOVE_PREFIX <prefix> <dx> <dy> (atomic 120fps drag translation without rebuilding visuals)
      if (op == "MOVE_PREFIX" && parts.Length >= 4) {
        int dx, dy;
        if (int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out dx) &&
            int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out dy)) {
          MovePrefixAtomic(parts[1], dx, dy);
        }
        return;
      }

      if (op == "HIDE" && parts.Length >= 2) {
        UnderlaySlot s;
        if (_slots.TryGetValue(parts[1], out s) && s.Visible) {
          ShowWindow(s.Hwnd, SW_HIDE);
          s.Visible = false;
          SyncZOrderTimer();
        }
        return;
      }

      if (op == "HIDE_PREFIX" && parts.Length >= 2) {
        string prefix = parts[1];
        foreach (var kv in _slots) {
          if (kv.Key.StartsWith(prefix, StringComparison.Ordinal) && kv.Value.Visible) {
            ShowWindow(kv.Value.Hwnd, SW_HIDE);
            kv.Value.Visible = false;
          }
        }
        SyncZOrderTimer();
        return;
      }

      if (op == "REMOVE" && parts.Length >= 2) {
        DisposeSlot(parts[1]);
        SyncZOrderTimer();
        return;
      }

      if (op == "REMOVE_PREFIX" && parts.Length >= 2) {
        string prefix = parts[1];
        var toRemove = new List<string>();
        foreach (var k in _slots.Keys) if (k.StartsWith(prefix, StringComparison.Ordinal)) toRemove.Add(k);
        foreach (var k in toRemove) DisposeSlot(k);
        SyncZOrderTimer();
        return;
      }

      // SET <key> <ownerHwnd> <physX> <physY> <physW> <physH> <physR> <sigma> [scale]
      if (op == "SET" && parts.Length >= 9) {
        string key = parts[1];
        long ownerVal;
        int x, y, w, h;
        float r, sigma;
        if (!long.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out ownerVal)) return;
        if (!int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out x)) return;
        if (!int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)) return;
        if (!int.TryParse(parts[5], NumberStyles.Integer, CultureInfo.InvariantCulture, out w)) return;
        if (!int.TryParse(parts[6], NumberStyles.Integer, CultureInfo.InvariantCulture, out h)) return;
        if (!float.TryParse(parts[7], NumberStyles.Float, CultureInfo.InvariantCulture, out r)) return;
        if (!float.TryParse(parts[8], NumberStyles.Float, CultureInfo.InvariantCulture, out sigma)) return;

        if (w <= 0 || h <= 0) {
          UnderlaySlot hiddenSlot;
          if (_slots.TryGetValue(key, out hiddenSlot) && hiddenSlot.Visible) {
            ShowWindow(hiddenSlot.Hwnd, SW_HIDE);
            hiddenSlot.Visible = false;
            SyncZOrderTimer();
          }
          return;
        }

        IntPtr ownerHwnd = new IntPtr(ownerVal);
        int sigmaKey = Math.Max(0, Math.Min(600, (int)Math.Round(sigma * 10f)));
        var slot = EnsureSlot(key, x, y, w, h, r, sigmaKey);
        if (slot == null) return;

        float fw = w, fh = h;
        float fr = Math.Max(0f, Math.Min(r, Math.Min(fw, fh) * 0.5f));
        if (slot.W != w || slot.H != h) {
          slot.Visual.Size = new Vector2(fw, fh);
          slot.Geometry.Size = new Vector2(fw, fh);
        }
        if (Math.Abs(slot.Radius - fr) > 0.1f) {
          slot.Geometry.CornerRadius = new Vector2(fr, fr);
          slot.Radius = fr;
        }
        if (slot.SigmaKey != sigmaKey) {
          slot.Visual.Brush = GetGlassBrush(sigmaKey);
          slot.SigmaKey = sigmaKey;
        }

        bool movedOrResized = !slot.Visible || slot.X != x || slot.Y != y || slot.W != w || slot.H != h;
        bool needZOrder = !slot.Visible || slot.OwnerHwnd != ownerHwnd || !IsOwnerAbove(slot.Hwnd, ownerHwnd);
        slot.X = x; slot.Y = y; slot.W = w; slot.H = h; slot.OwnerHwnd = ownerHwnd;

        if (needZOrder) {
          bool placed = false;
          if (ownerHwnd != IntPtr.Zero && IsWindow(ownerHwnd)) {
            placed = SetWindowPos(slot.Hwnd, ownerHwnd, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
          }
          if (!placed) {
            if (!slot.Visible) ShowWindow(slot.Hwnd, SW_SHOWNOACTIVATE);
            SetWindowPos(slot.Hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
          }
          slot.Visible = true;
          if (ownerHwnd != IntPtr.Zero && !IsOwnerAbove(slot.Hwnd, ownerHwnd)) {
            Console.WriteLine("RAISE " + key + " " + ownerVal.ToString(CultureInfo.InvariantCulture));
            Console.Out.Flush();
          }
        } else if (movedOrResized) {
          SetWindowPos(slot.Hwnd, IntPtr.Zero, x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER);
        }
        SyncZOrderTimer();
      }
    }

    static IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam) {
      if (hwnd == _msgHwnd) {
        if (msg == WM_APP_DRAIN) {
          string line;
          while (_queue.TryDequeue(out line)) {
            try {
              // A drag that outruns the desktop only needs its latest position.
              var group = ParseGroup(line);
              if (group != null) { QueueGroup(group); continue; }
              FlushGroup();
              HandleCommand(line);
            } catch { }
          }
          try { FlushGroup(); } catch { }
          return IntPtr.Zero;
        }
        if (msg == WM_TIMER && wParam == TIMER_ZORDER) {
          try { GuardVisibleZOrder(); } catch { }
          return IntPtr.Zero;
        }
        if (msg == WM_APP_QUIT) {
          PostQuitMessage(0);
          return IntPtr.Zero;
        }
      } else {
        if (msg == WM_NCHITTEST) return HTTRANSPARENT;
        if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
      }
      return DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    static void WatchParent(int parentPid) {
      if (parentPid <= 0) return;
      var t = new Thread(() => {
        IntPtr hProc = OpenProcess(SYNCHRONIZE, false, parentPid);
        if (hProc == IntPtr.Zero) {
          if (_msgHwnd != IntPtr.Zero) PostMessageW(_msgHwnd, WM_APP_QUIT, IntPtr.Zero, IntPtr.Zero);
          return;
        }
        try { WaitForSingleObject(hProc, 0xFFFFFFFF); } finally { CloseHandle(hProc); }
        if (_msgHwnd != IntPtr.Zero) PostMessageW(_msgHwnd, WM_APP_QUIT, IntPtr.Zero, IntPtr.Zero);
      });
      t.IsBackground = true;
      t.Start();
    }

    [STAThread]
    static int Main(string[] args) {
      try { SetProcessDpiAwareness(2); } catch { try { SetProcessDPIAware(); } catch { } }

      int parentPid = 0;
      for (int i = 0; i < args.Length - 1; i++) {
        if (args[i] == "--parent-pid") int.TryParse(args[i + 1], out parentPid);
      }

      IntPtr dqController;
      var dqo = new DispatcherQueueOptions {
        dwSize = Marshal.SizeOf(typeof(DispatcherQueueOptions)),
        threadType = 2,
        apartmentType = 2
      };
      if (CreateDispatcherQueueController(dqo, out dqController) < 0) return 10;

      try {
        _compositor = new Compositor();
        _interop = (ICompositorDesktopInterop)(object)_compositor;
      } catch {
        return 11;
      }

      _hInst = GetModuleHandleW(null);
      _wndProc = WndProc;
      var wc = new WNDCLASSEX {
        cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX)),
        lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
        hInstance = _hInst,
        lpszClassName = "GeminiPetDcompUnderlayClass"
      };
      RegisterClassExW(ref wc);

      _msgHwnd = CreateWindowExW(0, "GeminiPetDcompUnderlayClass", "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, _hInst, IntPtr.Zero);
      if (_msgHwnd == IntPtr.Zero) return 12;

      WatchParent(parentPid);

      var reader = new Thread(() => {
        try {
          string line;
          while ((line = Console.ReadLine()) != null) {
            _queue.Enqueue(line);
            PostMessageW(_msgHwnd, WM_APP_DRAIN, IntPtr.Zero, IntPtr.Zero);
          }
        } catch { }
        PostMessageW(_msgHwnd, WM_APP_QUIT, IntPtr.Zero, IntPtr.Zero);
      });
      reader.IsBackground = true;
      reader.Start();

      Console.WriteLine("READY");
      Console.Out.Flush();

      MSG msg;
      while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) {
        TranslateMessage(ref msg);
        DispatchMessageW(ref msg);
      }

      if (_timerActive && _msgHwnd != IntPtr.Zero) KillTimer(_msgHwnd, TIMER_ZORDER);
      var keys = new List<string>(_slots.Keys);
      foreach (var k in keys) DisposeSlot(k);
      foreach (var b in _brushes.Values) { try { b.Dispose(); } catch { } }
      try { if (_hostBackdrop != null) _hostBackdrop.Dispose(); } catch { }
      try { _compositor.Dispose(); } catch { }
      try { if (_msgHwnd != IntPtr.Zero) DestroyWindow(_msgHwnd); } catch { }
      return 0;
    }
  }
}
