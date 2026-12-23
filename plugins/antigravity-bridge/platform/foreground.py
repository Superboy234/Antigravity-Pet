"""Restore the unique Antigravity window without selecting any conversation."""
import json
import sys

from navigate import app_window, bring_forward, restore_window, window_api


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
