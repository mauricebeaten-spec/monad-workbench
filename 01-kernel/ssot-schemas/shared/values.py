"""Strict shared scalar validation. Errors contain field codes, never submitted data."""
from datetime import date
from decimal import Decimal
import re

UUID4 = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
COST = "PENDING_COST_VERIFICATION"


class Invalid(ValueError):
    def __init__(self, field, status="INVALID_INPUT"):
        self.field = field
        self.status = status
        super().__init__(field)


def require(test, field, status="INVALID_INPUT"):
    if not test:
        raise Invalid(field, status)


def fields(obj, required, optional=""):
    required = set(required.split())
    require(type(obj) is dict and required <= obj.keys() <= required.union(optional.split()), "fields")


def pattern(value, regex, field):
    require(type(value) is str and re.fullmatch(regex, value, re.ASCII), field)
    return value


def ref(value):
    return pattern(value, r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}", "reference")


def day(value):
    pattern(value, r"\d{4}-\d\d-\d\d", "date")
    date.fromisoformat(value)
    return value


def currency(value):
    return pattern(value, "[A-Z]{3}", "currency")


def units(value, minimum=1, maximum=10**9):
    require(type(value) is int and minimum <= value <= maximum, "quantity")
    return value


def amount(value):
    require(value is not None and value != "", "amount", COST)
    return Decimal(pattern(value, r"(?:0|[1-9]\d{0,13})(?:\.\d{1,8})?", "amount"))


def array(value):
    require(type(value) is list and len(value) <= 10000, "array")
    return value


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate_key")
        result[key] = value
    return result
