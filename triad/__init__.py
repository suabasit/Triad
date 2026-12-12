"""Triad: detect money-laundering rings and network motifs in directed graphs."""

__author__ = "Ahmad Basit"
__license__ = "MIT"
__version__ = "1.2.0"

from .analysis import MotifResult, analyze
from .null_model import randomize
from .relations import Relation, count_digraphs
from .triads import TRIAD_CLASSES, canonical_code, find_instances, triad_census, triad_class

__all__ = ["analyze", "MotifResult", "randomize", "TRIAD_CLASSES", "canonical_code",
           "triad_class", "triad_census", "find_instances", "Relation", "count_digraphs", "__version__"]
