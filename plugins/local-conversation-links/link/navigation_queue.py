"""Durable claims and per-request receipts for the legacy local URI inbox."""
import json
import math
import time
import uuid

from common import atomic, data, parse
from navigate import navigation_result

RECEIPT_RETENTION_SECONDS = 7 * 86400
REQUEST_LIFETIME_SECONDS = 120


class ReceiptPending(OSError):
    """An undispatched request was settled, but its receipt is not saved yet."""

    def __init__(self, claim, cid, result):
        super().__init__('receipt-pending')
        self.settlement = claim, cid, result


def prune_receipts(now=None):
    cutoff = (time.time() if now is None else now) - RECEIPT_RETENTION_SECONDS
    root = data()
    for receipt in (root / 'results').glob('*.json'):
        if not request_id(receipt.stem) or receipt.is_symlink():
            continue
        if (root / 'inbox' / receipt.name).exists() or (root / 'in-flight' / receipt.name).exists():
            continue
        try:
            if receipt.stat().st_mtime < cutoff:
                receipt.unlink(missing_ok=True)
        except OSError:
            continue


def request_id(value):
    try:
        candidate = uuid.UUID(value)
        return value if value in (candidate.hex, str(candidate)) else None
    except (TypeError, ValueError, AttributeError):
        return None


def target(req, rid):
    if not isinstance(req, dict) or req.get('id') != rid:
        raise ValueError('invalid-request')
    if req.get('kind') == 'new' and req.get('cid') is None:
        return None
    if req.get('kind') == 'conversation':
        return parse('agy-local://conversation/' + str(req.get('cid')))
    raise ValueError('invalid-request')


def receipt_time(record):
    if isinstance(record, dict) and type(record.get('at')) in (int, float):
        return record['at']
    return -math.inf


def finish(claim, cid, result):
    receipt = data() / 'results' / claim.name
    last = data() / 'last-result.json'
    try:
        answer = json.loads(receipt.read_text(encoding='utf-8-sig'))
    except FileNotFoundError:
        answer = {'request': claim.stem, 'cid': cid, **result, 'at': time.time()}
        atomic(receipt, answer)
        atomic(last, answer)
    except ValueError:
        # An unreadable committed receipt still prevents dispatch on restart.
        pass
    else:
        # A crash can leave a committed receipt without its legacy summary.
        if isinstance(answer, dict) and answer.get('request') == claim.stem:
            try:
                previous = json.loads(last.read_text(encoding='utf-8-sig'))
            except (FileNotFoundError, ValueError):
                previous = None
            if receipt_time(answer) > receipt_time(previous):
                atomic(last, answer)
    claim.unlink(missing_ok=True)


def recover_claims(report=None):
    failure = None
    for claim in (data() / 'in-flight').glob('*.json'):
        try:
            if not request_id(claim.stem) or claim.is_symlink():
                claim.unlink(missing_ok=True)
                continue
            req = read_claim(claim)
            try:
                cid = target(req, claim.stem)
            except ValueError:
                cid = None
            settled = (data() / 'results' / claim.name).exists()
            result = navigation_result('unknown', 'broker-interrupted')
            try:
                finish(claim, cid, result)
            finally:
                # A retry sees the receipt and stays quiet, so report as soon as it exists.
                if (report and not settled and (data() / 'results' / claim.name).exists()
                        and time.time() - receipt_time(req) <= REQUEST_LIFETIME_SECONDS):
                    report(result)
        except OSError as error:
            failure = failure or error
    if failure:
        raise failure


def read_claim(claim):
    for attempt in range(5):
        try:
            return json.loads(claim.read_text(encoding='utf-8-sig'))
        except ValueError:
            return None
        except OSError:
            if attempt == 4:
                raise
            time.sleep(0.05)


def reject(claim, cid, code, report):
    result = navigation_result('failed', code)
    try:
        finish(claim, cid, result)
    except OSError as error:
        raise ReceiptPending(claim, cid, result) from error
    finally:
        if report:
            report(result)


def claim_next(now=None, report=None):
    now = time.time() if now is None else now
    inbox = data() / 'inbox'
    candidates = []
    for file in inbox.glob('*.json'):
        try:
            candidates.append((file.stat().st_mtime_ns, file))
        except FileNotFoundError:
            continue
    for _, file in sorted(candidates):
        if not request_id(file.stem) or file.is_symlink() or (data() / 'results' / file.name).exists():
            file.unlink(missing_ok=True)
            continue
        claim = data() / 'in-flight' / file.name
        claim.parent.mkdir(parents=True, exist_ok=True)
        if claim.exists():
            file.unlink(missing_ok=True)
            continue
        try:
            file.rename(claim)
        except FileNotFoundError:
            continue
        try:
            req = read_claim(claim)
        except OSError:
            return reject(claim, None, 'request-unreadable', report)
        try:
            cid = target(req, claim.stem)
            at = req.get('at')
            if type(at) not in (int, float) or not math.isfinite(at) or at > now + 5:
                raise ValueError('invalid-request')
        except (ValueError, OverflowError):
            return reject(claim, None, 'invalid-request', report)
        if now - at > REQUEST_LIFETIME_SECONDS:
            return reject(claim, cid, 'request-expired', report)
        return claim, cid
    return None
