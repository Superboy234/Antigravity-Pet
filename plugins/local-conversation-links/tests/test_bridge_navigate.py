import importlib.util
from pathlib import Path
import types
import unittest
from unittest.mock import patch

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
