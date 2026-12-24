"""Counts for the login monitor."""
from collections import namedtuple

Login = namedtuple("Login", "time user address")  # time in seconds, any order


def distinct_addresses(logins, window=600):
    """
    For each login, in the order given: from how many different addresses the same user logged in during the `window`
    seconds before it. Both ends count: logins at exactly `time` and at exactly `time - window` are included, also when
    they come later in the list. The login itself counts too. `logins` is not changed.
    """
    order = sorted(range(len(logins)), key=lambda i: logins[i].time)
    by_user = {}
    for i in order:
        by_user.setdefault(logins[i].user, []).append(i)
    result = [0] * len(logins)
    for mine in by_user.values():
        count = {}
        first = last = 0
        for i in mine:
            time = logins[i].time
            while last < len(mine) and logins[mine[last]].time <= time:
                address = logins[mine[last]].address
                count[address] = count.get(address, 0) + 1
                last += 1
            while logins[mine[first]].time < time - window:
                address = logins[mine[first]].address
                count[address] -= 1
                if not count[address]:
                    del count[address]
                first += 1
            result[i] = len(count)
    return result
