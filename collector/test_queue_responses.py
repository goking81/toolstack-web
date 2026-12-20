from http.client import IncompleteRead, RemoteDisconnected
import unittest
from unittest.mock import MagicMock

from shared_queue import QueueUnavailable, SharedQueue


class QueueResponseTests(unittest.TestCase):
    def setUp(self):
        self.queue = SharedQueue("https://project.test", "sb_publishable_test", "user@test.example", "fixture")
        self.queue.access_token = MagicMock(return_value="fixture")
        self.queue.opener = MagicMock()
        self.response = self.queue.opener.open.return_value.__enter__.return_value
        self.response.chunked = True

    def test_complete_chunked_ack_does_not_replay_a_write(self):
        self.response.read.side_effect = IncompleteRead(b'true')
        self.assertIs(self.queue.rpc("toolstack_complete_draft", {}), True)
        self.queue.opener.open.assert_called_once()

    def test_missing_data_is_never_accepted(self):
        for content, expected in [(b'{"status":',None), (b'123',None), (b'true',4)]:
            self.response.read.side_effect = IncompleteRead(content, expected)
            with self.assertRaises(QueueUnavailable):
                self.queue.rpc("toolstack_begin_analysis", {})
        self.assertEqual(self.queue.opener.open.call_count, 3)

    def test_only_read_only_taxonomy_allows_reconnect(self):
        self.response.read.side_effect = [RemoteDisconnected(),b'{"purposes":["test"]}',RemoteDisconnected()]
        self.assertEqual(self.queue.rpc("toolstack_collection_taxonomy", {}), {"purposes":["test"]})
        with self.assertRaises(QueueUnavailable):
            self.queue.claim()
        self.assertEqual(self.queue.opener.open.call_count, 3)
