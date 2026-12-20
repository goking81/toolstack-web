"""完整模式从共享站点接手 Stars，断网恢复时仍继续处理收藏。"""
import unittest
from unittest.mock import Mock, patch

from processor import main, sync_overdue_stars
from shared_queue import QueueUnavailable


class WatchTest(unittest.TestCase):
    @patch('processor.sync_stars')
    def test_fallback(self, sync):
        queue = Mock()
        queue.rpc.side_effect = [{}, QueueUnavailable(), {'login':'example'}]
        for _ in range(3):
            sync_overdue_stars(queue)
        sync.assert_called_once()
        stars, device = sync.call_args.args
        self.assertIs(device, queue)
        self.assertEqual((stars.login, stars.limit, stars.interval, stars.token), ('example', 500, 60, None))

    def test_offline_start(self):
        with patch('processor.SharedQueue.from_environment') as queue, \
                patch('processor.GitHubStars.from_environment', return_value=None), \
                patch('processor.ChatModel.from_environment'), patch('processor.find_spec', return_value=True), \
                patch('processor.process_one', side_effect=[QueueUnavailable(), 'empty']) as process, \
                patch('processor.time.sleep', side_effect=[None, KeyboardInterrupt]) as sleep:
            queue.return_value.rpc.side_effect = QueueUnavailable()
            self.assertEqual(main(['--watch']), 0)
            self.assertEqual(process.call_count, 2)
            self.assertEqual([c.args[0] for c in sleep.call_args_list], [30, 5])
