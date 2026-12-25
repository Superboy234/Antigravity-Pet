import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

# The bridge's UI adapter. It imports uiautomation only inside functions, and
# every function that would do so is replaced by a fake control tree here.
SOURCE = Path(__file__).resolve().parents[2] / 'antigravity-bridge' / 'platform' / 'navigate.py'
SPEC = importlib.util.spec_from_file_location('bridge_platform_navigate', SOURCE)
navigate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(navigate)

APP = 'https://127.0.0.1:5173/'


class Control:
    NativeWindowHandle = 1
    IsOffscreen = False

    def __init__(self, kind, name='', url='', children=()):
        self.ControlTypeName = kind
        self.Name = name
        self.url = url
        self.children = list(children)

    def GetChildren(self):
        return self.children

    def GetValuePattern(self):
        return types.SimpleNamespace(Value=self.url)


def link(url, name='New chat'):
    return Control('HyperlinkControl', name, url)


class NewConversation(unittest.TestCase):
    def open_new(self, *controls, documents=None):
        """Invoked controls and the outcome of new_conversation() on a fake window."""
        if documents is None:
            documents = [Control('DocumentControl', 'Antigravity', APP)]
        root = Control('WindowControl', children=[*controls, *documents])
        invoked = []
        with patch.object(navigate, 'document_controls', return_value=documents), \
                patch.object(navigate, 'invoke_once', invoked.append), \
                patch.object(navigate, 'confirm_destination', return_value=True):
            try:
                outcome = navigate.new_conversation(root, object())
            except Exception as error:
                outcome = type(error)
        return invoked, outcome

    def test_content_link_is_not_preferred_over_the_native_button(self):
        native = Control('ButtonControl', 'New Conversation')
        for url in ('https://evil.example/', 'http://127.0.0.1:5173/', 'https://127.0.0.1:9999/', 'https://[x/'):
            with self.subTest(url=url):
                self.assertEqual(self.open_new(native, link(url)), ([native], 'new-conversation-opened'))

    def test_content_link_does_not_block_the_native_link(self):
        native = link(APP, 'New Conversation')
        for url in ('https://evil.example/', 'http://127.0.0.1:5173/', 'https://127.0.0.1:9999/', 'https://[x/'):
            with self.subTest(url=url):
                self.assertEqual(self.open_new(native, link(url)), ([native], 'new-conversation-opened'))

    def test_content_link_alone_is_never_invoked(self):
        self.assertEqual(self.open_new(link('https://evil.example/')), ([], RuntimeError))

    def test_native_link_works_without_a_unique_app_document(self):
        native = link(APP)
        two = [Control('DocumentControl', url=APP), Control('DocumentControl', url=APP + 'history')]
        for documents in ([], two):
            with self.subTest(documents=len(documents)):
                self.assertEqual(self.open_new(native, link('https://evil.example/'), documents=documents),
                                 ([native], 'new-conversation-opened'))

    def test_two_native_entries_are_still_ambiguous(self):
        self.assertEqual(self.open_new(link(APP), link(APP)), ([], RuntimeError))
        button = Control('ButtonControl', 'New chat')
        self.assertEqual(self.open_new(button, button), ([], RuntimeError))


CID = '00000000-0000-4000-8000-000000000001'
APP_WINDOW, OTHER_WINDOW = 1, 2


class ForegroundDenied(unittest.TestCase):
    """Windows refuses SetForegroundWindow to a helper that does not own the
    user's click, unless it shares the input queue of the foreground window."""

    def setUp(self):
        self.front = OTHER_WINDOW
        self.attached = False
        self.key_down = False
        self.now = 0.0
        self.user = user = MagicMock(name='user32')
        user.IsWindowVisible.return_value = True
        user.IsIconic.return_value = False
        user.GetForegroundWindow.side_effect = lambda: self.front
        user.SetForegroundWindow.side_effect = self.activate
        user.AttachThreadInput.side_effect = self.attach
        user.GetWindowThreadProcessId.return_value = 20
        user.GetAsyncKeyState.side_effect = lambda key: -0x8000 if self.key_down else 0
        kernel = MagicMock(name='kernel32')
        kernel.GetCurrentThreadId.return_value = 10
        clock = types.SimpleNamespace(monotonic=lambda: self.now, sleep=self.sleep)
        for change in (patch('ctypes.WinDLL', return_value=kernel), patch.object(navigate, 'time', clock)):
            change.start()
            self.addCleanup(change.stop)

    def sleep(self, seconds):
        self.now += seconds

    def activate(self, hwnd):
        if self.attached:
            self.front = hwnd
        return self.attached

    def attach(self, current, foreground, join):
        self.assertEqual((current, foreground), (10, 20))
        self.attached = join
        return True

    def go(self, shown):
        """Outcome of go() for CID while the window shows the conversation shown[0]."""
        root = Control('WindowControl')
        target = link(APP + 'c/' + CID)
        with patch.object(navigate, 'current_conversation', lambda _: shown[0]), \
                patch.object(navigate, 'conversation_link', return_value=target), \
                patch.object(navigate, 'invoke_once', side_effect=lambda _: shown.__setitem__(0, CID)) as invoke:
            try:
                outcome = navigate.go(root, self.user, CID)
            except Exception as error:
                outcome = type(error)
        return outcome, invoke.call_count

    def test_open_conversation_is_brought_in_front(self):
        self.assertEqual(self.go([CID]), ('already-open', 0))
        self.assertEqual((self.front, self.attached), (APP_WINDOW, False))

    def test_invoked_conversation_is_brought_in_front(self):
        self.assertEqual(self.go([None]), ('opened', 1))
        self.assertEqual((self.front, self.attached), (APP_WINDOW, False))

    def test_input_queue_is_not_joined_while_a_key_is_held(self):
        self.key_down = True
        self.assertEqual(self.go([CID]), (navigate.NavigationResultUnknown, 0))
        self.user.AttachThreadInput.assert_not_called()
        self.assertEqual(self.front, OTHER_WINDOW)

    def test_window_is_brought_in_front_once_the_mouse_button_is_released(self):
        self.user.GetAsyncKeyState.side_effect = lambda key: -0x8000 if self.now < .4 else 0
        self.assertTrue(navigate.bring_forward(self.user, APP_WINDOW))
        self.assertEqual((self.front, self.attached), (APP_WINDOW, False))

    def test_another_window_chosen_while_waiting_is_left_in_front(self):
        def key(_):
            if self.now >= .4:
                self.front = 3
                return 0
            return -0x8000
        self.user.GetAsyncKeyState.side_effect = key
        self.assertFalse(navigate.bring_forward(self.user, APP_WINDOW))
        self.assertEqual(self.front, 3)
        self.user.AttachThreadInput.assert_not_called()

    def test_a_moment_without_a_foreground_window_is_waited_out(self):
        self.user.GetForegroundWindow.side_effect = lambda: self.front if self.now >= .1 else None
        self.assertTrue(navigate.bring_forward(self.user, APP_WINDOW))
        self.assertEqual(self.front, APP_WINDOW)

    def test_a_dialog_of_the_app_counts_as_the_app(self):
        self.user.GetAncestor.side_effect = lambda hwnd, _: APP_WINDOW if hwnd == 7 else hwnd
        self.front = 7
        self.assertTrue(navigate.bring_forward(self.user, APP_WINDOW))
        self.assertEqual(self.front, 7)
        self.user.SetForegroundWindow.assert_not_called()

    def test_foreground_helper_still_restores_the_window(self):
        spec = importlib.util.spec_from_file_location('bridge_platform_foreground', SOURCE.with_name('foreground.py'))
        foreground = importlib.util.module_from_spec(spec)
        output = io.StringIO()
        with patch.dict(sys.modules, {'navigate': navigate, 'uiautomation': types.ModuleType('uiautomation')}):
            spec.loader.exec_module(foreground)
            with patch.object(foreground, 'app_window', return_value=Control('WindowControl')), \
                    patch.object(foreground, 'window_api', return_value=self.user), \
                    contextlib.redirect_stdout(output):
                self.assertEqual(foreground.main(), 0)
        self.assertEqual(output.getvalue(), '{"ok": true}\n')
        self.assertEqual(self.front, APP_WINDOW)


if __name__ == '__main__':
    unittest.main()
