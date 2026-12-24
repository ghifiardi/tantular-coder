"""Counts for the login monitor."""
from collections import namedtuple

Login = namedtuple("Login", "time user address")  # time in seconds, any order


def distinct_addresses(logins, window=600):
    """
    For each login, in the order given: from how many different addresses the same user logged in during the `window`
    seconds before it. Both ends count: logins at exactly `time` and at exactly `time - window` are included, also when
    they come later in the list. The login itself counts too. `logins` is not changed.
    """
    result = []
    for login in logins:
        seen = set()
        for other in logins:
            if other.user == login.user and login.time - window <= other.time <= login.time:
                seen.add(other.address)
        result.append(len(seen))
    return result
