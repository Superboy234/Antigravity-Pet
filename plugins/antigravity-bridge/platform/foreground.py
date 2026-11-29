"""Restore the unique Antigravity window without selecting any conversation."""
import ctypes
from ctypes import wintypes
import json
import sys
import time

from navigate import app_window, foreground_matches, restore_window, window_api


def bring_forward(user, hwnd):
    original = user.GetForegroundWindow()
    if foreground_matches(user, hwnd, lambda: True):
        return True
    user.SetForegroundWindow(hwnd)
    for _ in range(4):
        if foreground_matches(user, hwnd, lambda: True):
            return True
        time.sleep(.04)

    # The Bridge helper does not own the click delivered to the desktop pet.
    # Join the original foreground queue for the activation call only.
    if not original or user.GetForegroundWindow() != original:
        return False
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, wintypes.LPDWORD]
    user.GetWindowThreadProcessId.restype = wintypes.DWORD
    user.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user.AttachThreadInput.restype = wintypes.BOOL
    user.BringWindowToTop.argtypes = [wintypes.HWND]
    user.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user.GetAsyncKeyState.restype = ctypes.c_short
    if any(user.GetAsyncKeyState(key) & 0x8000 for key in (1, 2, 4, 16, 17, 18, 91, 92)):
        return False
    foreground_thread = user.GetWindowThreadProcessId(original, None)
    current_thread = ctypes.WinDLL('kernel32').GetCurrentThreadId()
    if not foreground_thread or foreground_thread == current_thread:
        return False
    if not user.AttachThreadInput(current_thread, foreground_thread, True):
        return False
    try:
        if user.GetForegroundWindow() == original:
            user.BringWindowToTop(hwnd)
            user.SetForegroundWindow(hwnd)
    finally:
        user.AttachThreadInput(current_thread, foreground_thread, False)
    for _ in range(20):
        if foreground_matches(user, hwnd, lambda: True):
            return True
        if user.GetForegroundWindow() not in (original, hwnd):
            return False
        time.sleep(.05)
    return False


def main():
    import uiautomation as auto

    try:
        hwnd = app_window(auto, restore_hidden=True).NativeWindowHandle
        user = window_api()
        if not restore_window(user, hwnd):
            result = {'ok': False, 'code': 'navigation-target-unavailable'}
        elif not bring_forward(user, hwnd):
            result = {'ok': False, 'code': 'navigation-result-unknown'}
        else:
            result = {'ok': True}
    except Exception:
        result = {'ok': False}
    print(json.dumps(result))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
