"""Wattson Intelligence Engine V2 (hybrid recurring + temporary waste detection). V1 (detect.py) is unchanged."""
from .config import ENGINE_VERSION, IntelligenceConfig
from .engine import run_intelligence

__all__ = ["ENGINE_VERSION", "IntelligenceConfig", "run_intelligence"]
