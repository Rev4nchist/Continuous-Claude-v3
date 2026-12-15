"""Embedding generation service.

Phase 5: Embedding Pipeline Integration

Provides embedding generation for archival memory with:
- Multiple provider support (OpenAI, mock for testing)
- Content-based caching to avoid duplicate API calls
- Batch processing for efficiency
- Rate limiting and retry logic
- Configurable dimensions

Usage:
    # OpenAI provider (requires OPENAI_API_KEY)
    embedder = EmbeddingService(provider="openai")
    embedding = await embedder.embed("Some text to embed")

    # Mock provider (for testing, no API calls)
    embedder = EmbeddingService(provider="mock")
    embedding = await embedder.embed("Some text to embed")

    # Batch embedding
    embeddings = await embedder.embed_batch(["Text 1", "Text 2", "Text 3"])

    # With caching enabled (default)
    embedder = EmbeddingService(provider="openai", cache_enabled=True)
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import threading
from abc import ABC, abstractmethod

import httpx


class EmbeddingError(Exception):
    """Error raised when embedding generation fails."""

    pass


class EmbeddingProvider(ABC):
    """Abstract embedding provider protocol.

    All embedding providers must implement:
    - embed(text) -> list[float]: Generate embedding for text
    - dimension: int: Embedding dimension
    """

    @abstractmethod
    async def embed(self, text: str) -> list[float]:
        """Generate embedding for text."""
        ...

    @abstractmethod
    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts."""
        ...

    @property
    @abstractmethod
    def dimension(self) -> int:
        """Embedding dimension."""
        ...


class OpenAIEmbeddingProvider(EmbeddingProvider):
    """OpenAI text-embedding-3-small provider.

    Uses the OpenAI embeddings API for generating embeddings.
    Requires OPENAI_API_KEY environment variable.

    Dimension: 1536 (text-embedding-3-small)
    """

    DIMENSION = 1536
    MODEL = "text-embedding-3-small"
    API_URL = "https://api.openai.com/v1/embeddings"
    DEFAULT_MAX_BATCH_SIZE = 100
    DEFAULT_MAX_RETRIES = 3
    RETRY_DELAY = 0.5  # seconds

    def __init__(
        self,
        api_key: str | None = None,
        max_batch_size: int = DEFAULT_MAX_BATCH_SIZE,
        max_retries: int = DEFAULT_MAX_RETRIES,
    ):
        """Initialize OpenAI embedding provider.

        Args:
            api_key: OpenAI API key (defaults to OPENAI_API_KEY env var)
            max_batch_size: Maximum texts per API call (default 100)
            max_retries: Maximum retry attempts for transient errors
        """
        self.api_key = api_key or os.environ.get("OPENAI_API_KEY")
        if not self.api_key:
            raise ValueError("OPENAI_API_KEY environment variable required")

        self.max_batch_size = max_batch_size
        self.max_retries = max_retries
        self._client = httpx.AsyncClient(timeout=30.0)

    async def aclose(self) -> None:
        """Close the persistent HTTP client."""
        await self._client.aclose()

    async def __aenter__(self) -> OpenAIEmbeddingProvider:
        """Enter async context manager."""
        return self

    async def __aexit__(self, *args) -> None:
        """Exit async context manager and close client."""
        await self.aclose()

    async def embed(self, text: str) -> list[float]:
        """Generate embedding for a single text.

        Args:
            text: Text to embed

        Returns:
            Embedding vector (1536 dimensions)

        Raises:
            EmbeddingError: If API call fails after retries
        """
        embeddings = await self._call_api([text])
        return embeddings[0]

    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts.

        Automatically splits into chunks to respect API limits.

        Args:
            texts: List of texts to embed

        Returns:
            List of embedding vectors
        """
        if not texts:
            return []

        all_embeddings: list[list[float]] = []

        # Split into chunks
        for i in range(0, len(texts), self.max_batch_size):
            chunk = texts[i : i + self.max_batch_size]
            chunk_embeddings = await self._call_api(chunk)
            all_embeddings.extend(chunk_embeddings)

        return all_embeddings

    async def _call_api(self, texts: list[str]) -> list[list[float]]:
        """Call OpenAI embeddings API with retry logic.

        Args:
            texts: List of texts to embed (must fit in one batch)

        Returns:
            List of embedding vectors

        Raises:
            EmbeddingError: If API call fails after retries
        """
        last_error: Exception | None = None

        for attempt in range(self.max_retries):
            try:
                response = await self._client.post(
                    self.API_URL,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={
                        "model": self.MODEL,
                        "input": texts if len(texts) > 1 else texts[0],
                    },
                )
                response.raise_for_status()
                data = response.json()

                # Sort by index to preserve order
                sorted_data = sorted(data["data"], key=lambda x: x.get("index", 0))
                return [item["embedding"] for item in sorted_data]

            except Exception as e:
                last_error = e
                if attempt < self.max_retries - 1:
                    await asyncio.sleep(self.RETRY_DELAY * (attempt + 1))

        raise EmbeddingError(f"API call failed after {self.max_retries} attempts: {last_error}")

    @property
    def dimension(self) -> int:
        """OpenAI text-embedding-3-small dimension."""
        return self.DIMENSION


class VoyageEmbeddingProvider(EmbeddingProvider):
    """Voyage AI embedding provider.

    Supports multiple Voyage models optimized for different use cases:
    - voyage-3: General purpose (1024 dim)
    - voyage-code-3: Code understanding (1024 dim)
    - voyage-3-lite: Lightweight (512 dim)

    Requires VOYAGE_API_KEY environment variable.
    """

    MODELS = {
        "voyage-3": 1024,
        "voyage-3-large": 1024,  # Higher quality, same dims
        "voyage-code-3": 1024,
        "voyage-3-lite": 512,
    }
    API_URL = "https://api.voyageai.com/v1/embeddings"
    DEFAULT_MAX_BATCH_SIZE = 128  # Voyage supports up to 128
    DEFAULT_MAX_RETRIES = 3
    RETRY_DELAY = 0.5

    def __init__(
        self,
        model: str = "voyage-3",
        api_key: str | None = None,
        max_batch_size: int = DEFAULT_MAX_BATCH_SIZE,
        max_retries: int = DEFAULT_MAX_RETRIES,
    ):
        """Initialize Voyage embedding provider.

        Args:
            model: Voyage model name (voyage-3, voyage-code-3, voyage-3-lite)
            api_key: Voyage API key (defaults to VOYAGE_API_KEY env var)
            max_batch_size: Maximum texts per API call (default 128)
            max_retries: Maximum retry attempts for transient errors
        """
        if model not in self.MODELS:
            raise ValueError(
                f"Unknown Voyage model: {model}. Available: {list(self.MODELS.keys())}"
            )

        self.model = model
        self._dimension = self.MODELS[model]
        self.api_key = api_key or os.environ.get("VOYAGE_API_KEY")

        if not self.api_key:
            raise ValueError("VOYAGE_API_KEY environment variable required")

        self.max_batch_size = max_batch_size
        self.max_retries = max_retries
        self._client = httpx.AsyncClient(timeout=30.0)

    async def aclose(self) -> None:
        """Close the persistent HTTP client."""
        await self._client.aclose()

    async def __aenter__(self) -> VoyageEmbeddingProvider:
        """Enter async context manager."""
        return self

    async def __aexit__(self, *args) -> None:
        """Exit async context manager and close client."""
        await self.aclose()

    async def embed(self, text: str) -> list[float]:
        """Generate embedding for a single text."""
        embeddings = await self._call_api([text])
        return embeddings[0]

    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts."""
        if not texts:
            return []

        all_embeddings: list[list[float]] = []

        for i in range(0, len(texts), self.max_batch_size):
            chunk = texts[i : i + self.max_batch_size]
            chunk_embeddings = await self._call_api(chunk)
            all_embeddings.extend(chunk_embeddings)

        return all_embeddings

    async def _call_api(self, texts: list[str]) -> list[list[float]]:
        """Call Voyage embeddings API with retry logic."""
        last_error: Exception | None = None
        last_response_text: str | None = None

        for attempt in range(self.max_retries):
            try:
                response = await self._client.post(
                    self.API_URL,
                    headers={
                        "Authorization": f"Bearer {self.api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": self.model,
                        "input": texts,
                        "input_type": "document",
                    },
                )

                # Store response text before raising for status
                last_response_text = response.text
                response.raise_for_status()
                data = response.json()

                # Sort by index to preserve order
                sorted_data = sorted(data["data"], key=lambda x: x.get("index", 0))
                return [item["embedding"] for item in sorted_data]

            except httpx.HTTPStatusError as e:
                last_error = e
                if attempt < self.max_retries - 1:
                    await asyncio.sleep(self.RETRY_DELAY * (attempt + 1))
            except Exception as e:
                last_error = e
                f"{type(e).__name__}: {str(e)}"
                if attempt < self.max_retries - 1:
                    await asyncio.sleep(self.RETRY_DELAY * (attempt + 1))

        # Detailed error message
        error_msg = f"Voyage API call failed after {self.max_retries} attempts.\n"
        error_msg += f"Last error: {type(last_error).__name__}: {str(last_error)}\n"
        if last_response_text:
            error_msg += f"Response body: {last_response_text[:500]}"
        raise EmbeddingError(error_msg)

    @property
    def dimension(self) -> int:
        """Return model dimension."""
        return self._dimension


# Store and index runs use the running embedding daemon (card embed-store-via-daemon) instead of
# loading a second copy of the model. CCV3_EMBED_VIA_DAEMON=0 keeps the old in-process load.
DAEMON_SWITCH_ENV = "CCV3_EMBED_VIA_DAEMON"
DAEMON_MODEL = "BAAI/bge-large-en-v1.5"  # the only model the daemon serves
# The ping value is the one recall_learnings settled on: a 0.2 s ping timed out under load, the
# caller loaded its own model and a hook ran past its budget.
DAEMON_PING_TIMEOUT_S = 1.5
DAEMON_EMBED_TIMEOUT_S = 5.0
# One daemon call per chunk. A recall waits at most 2.5 s for the daemon's single encode thread.
# Measured 12-13: 8 short texts hold it 0.5 to 1.0 s, 100 texts hold it 5.4 to 5.8 s. A chunk of
# 4 holds it well under a second, and one chunk call may wait for a busy daemon up to 10 s.
DAEMON_BATCH_CHUNK = 4
DAEMON_BATCH_TIMEOUT_S = 10.0
_FALLBACK_LOGGED = False


def _daemon_module():
    """The embedding daemon client module, or None when it cannot be imported or set up.

    Importing the module creates ~/.claude/run, so an import can raise OSError or PermissionError:
    any failure here means "embed in-process", never a failed store.
    """
    try:
        from core import embedding_daemon  # type: ignore[import-not-found]

        return embedding_daemon
    except Exception:  # noqa: BLE001
        pass
    try:
        from scripts.core import embedding_daemon  # type: ignore[import-not-found]

        return embedding_daemon
    except Exception:  # noqa: BLE001
        return None


def _log_fallback_once(reason: str) -> None:
    """Say once per process why the store path embeds in-process. Never logs the text."""
    global _FALLBACK_LOGGED
    if _FALLBACK_LOGGED:
        return
    _FALLBACK_LOGGED = True
    import sys

    print(
        f"[embedding] daemon not used ({reason}); embedding in-process",
        file=sys.stderr,
        flush=True,
    )


class LocalEmbeddingProvider(EmbeddingProvider):
    """Local embedding provider using sentence-transformers.

    Runs embeddings locally - no API calls, no cost, works offline.

    Supported models:
    - BAAI/bge-large-en-v1.5: High quality, 1024 dim (default, matches Voyage)
    - BAAI/bge-base-en-v1.5: Good balance, 768 dim
    - all-MiniLM-L6-v2: Fast but outdated, 384 dim
    - all-mpnet-base-v2: Medium quality, 768 dim

    Default is bge-large-en-v1.5 to match the 1024-dim schema used by Voyage.
    This ensures local embeddings are compatible with existing stored embeddings.

    Requires: pip install sentence-transformers torch
    RAM: ~3-4GB for bge-large, works on 8GB+ machines
    """

    MODELS = {
        "BAAI/bge-large-en-v1.5": 1024,  # Default - matches Voyage dim
        "BAAI/bge-base-en-v1.5": 768,
        "all-MiniLM-L6-v2": 384,
        "all-mpnet-base-v2": 768,
    }

    def __init__(
        self,
        model: str = "BAAI/bge-large-en-v1.5",
        device: str | None = None,
    ):
        """Initialize local embedding provider.

        The model loads lazily when the running embedding daemon can serve this model: a store or
        index run then never holds a second 1.3 GB copy. It loads at once (today's behaviour) when
        CCV3_EMBED_VIA_DAEMON=0, when a device is set, when the model is not the daemon's model, or
        when the dimension is not known without a load.

        Args:
            model: Model name from sentence-transformers
            device: Device to use ('cpu', 'cuda', 'mps', or None for auto)
        """
        self.model_name = model
        self._device = device
        self._model = None
        # The fallback load runs in an executor thread, so two concurrent calls can reach it
        # together. The lock makes them build one model.
        self._load_lock = threading.Lock()
        self._dimension = self.MODELS.get(model)
        if not self._daemon_eligible() or self._dimension is None:
            self._load_model()

    def _daemon_eligible(self) -> bool:
        """True when the daemon may serve this provider (switch on, default device, its model)."""
        if os.environ.get(DAEMON_SWITCH_ENV, "1").strip() == "0":
            return False
        return self._device is None and self.model_name == DAEMON_MODEL

    def _load_model(self):
        """Load the in-process model once and learn its dimension.

        Blocking: an async caller runs it in an executor. The lock lets concurrent callers
        wait for one load instead of starting their own.
        """
        if self._model is not None:
            return self._model
        with self._load_lock:
            if self._model is not None:
                return self._model
            try:
                from sentence_transformers import SentenceTransformer
            except ImportError:
                raise ImportError(
                    "sentence-transformers required for local embeddings. "
                    "Install with: pip install sentence-transformers torch"
                )
            model = SentenceTransformer(self.model_name, device=self._device)
            self._dimension = model.get_sentence_embedding_dimension()
            self._model = model  # set last: another thread reads it without the lock
            return model

    def _daemon_vectors(self, texts: list[str], single: bool) -> list[list[float]] | None:
        """Embed through the running daemon. None means: fall back to the in-process model.

        Blocking socket calls: run this in an executor. The first failure of a process logs its
        reason once (never the text).
        """
        if not self._daemon_eligible():
            return None
        reason, vectors = self._try_daemon(texts, single)
        if vectors is None:
            _log_fallback_once(reason)
        return vectors

    def _daemon_not_usable(self, ed) -> str:
        """The fallback reason when the daemon cannot serve this provider now, else ''."""
        alive, info = ed.daemon_is_alive()
        if not alive or not info:
            return "daemon_not_alive"
        ping = ed.ping_daemon(timeout_s=DAEMON_PING_TIMEOUT_S)
        if not ping:
            return "ping_failed"
        if not ping.get("ready"):
            return "model_not_ready"
        if ping.get("model") != self.model_name:
            return "daemon_model_mismatch"
        if ping.get("dim") != self._dimension:
            return "daemon_dim_mismatch"
        return ""

    def _try_daemon(self, texts: list[str], single: bool) -> tuple[str, list[list[float]] | None]:
        ed = _daemon_module()
        if ed is None:
            return "daemon_import_error", None
        vectors: list[list[float]] = []
        try:
            reason = self._daemon_not_usable(ed)
            if reason:
                return reason, None
            # A batch goes in small chunks: the daemon encodes one request at a time, first in
            # first out, so a recall that arrives between two chunks runs between them.
            n = len(texts)
            step = n if single else DAEMON_BATCH_CHUNK
            for start in range(0, n, step):
                chunk = texts[start : start + step]
                if single:
                    resp = ed.embed_via_daemon(chunk[0], timeout_s=DAEMON_EMBED_TIMEOUT_S)
                else:
                    resp = ed.embed_batch_via_daemon(chunk, timeout_s=DAEMON_BATCH_TIMEOUT_S)
                if resp is None:
                    return "embed_failed", None
                key = "vector" if single else "vectors"
                if key not in resp:
                    return "embed_no_vector", None
                got = [resp[key]] if single else resp[key]
                if len(got) != len(chunk):
                    return "embed_bad_vector", None
                vectors.extend(got)
        except Exception:  # noqa: BLE001 - a store or index run must never fail on the daemon
            return "daemon_error", None
        if any(not isinstance(v, list) or len(v) != self._dimension for v in vectors):
            return "embed_bad_vector", None
        return "", vectors

    async def embed(self, text: str) -> list[float]:
        """Generate embedding for a single text."""
        loop = asyncio.get_event_loop()
        via_daemon = await loop.run_in_executor(None, lambda: self._daemon_vectors([text], True))
        if via_daemon is not None:
            return via_daemon[0]
        model = await loop.run_in_executor(None, self._load_model)
        embedding = await loop.run_in_executor(
            None, lambda: model.encode(text, convert_to_numpy=True).tolist()
        )
        return embedding

    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts."""
        if not texts:
            return []

        loop = asyncio.get_event_loop()
        via_daemon = await loop.run_in_executor(None, lambda: self._daemon_vectors(texts, False))
        if via_daemon is not None:
            return via_daemon
        model = await loop.run_in_executor(None, self._load_model)
        embeddings = await loop.run_in_executor(
            None, lambda: model.encode(texts, convert_to_numpy=True).tolist()
        )
        return embeddings

    @property
    def dimension(self) -> int:
        """Return model dimension."""
        return self._dimension


# Global reference for lazy import in EmbeddingService
SentenceTransformer = None


class MockEmbeddingProvider(EmbeddingProvider):
    """Mock embedding provider for testing.

    Generates deterministic embeddings based on text hash.
    No API calls required.

    Features:
    - Same text always returns same embedding
    - Different texts return different embeddings
    - Configurable dimension
    """

    DEFAULT_DIMENSION = 1536

    def __init__(self, dimension: int = DEFAULT_DIMENSION):
        """Initialize mock provider.

        Args:
            dimension: Embedding dimension (default 1536 to match OpenAI)
        """
        self._dimension = dimension

    async def embed(self, text: str) -> list[float]:
        """Generate deterministic embedding from text hash.

        Args:
            text: Text to embed

        Returns:
            Deterministic embedding vector based on text hash
        """
        # Create deterministic embedding from hash
        text_hash = hashlib.sha256(text.encode()).hexdigest()

        # Generate embedding values from hash
        embedding = []
        for i in range(self._dimension):
            # Use different parts of hash for each dimension
            byte_idx = i % 32
            byte_val = int(text_hash[byte_idx * 2 : byte_idx * 2 + 2], 16)
            # Normalize to [-1, 1] range with some variation
            normalized = ((byte_val + i) % 256) / 255.0 * 2 - 1
            embedding.append(normalized)

        return embedding

    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts.

        Args:
            texts: List of texts to embed

        Returns:
            List of embedding vectors
        """
        return [await self.embed(text) for text in texts]

    @property
    def dimension(self) -> int:
        """Return configured dimension."""
        return self._dimension


class EmbeddingService:
    """Embedding service with caching and provider abstraction.

    Main entry point for generating embeddings. Supports:
    - Multiple providers (OpenAI, mock)
    - Content-based caching
    - Batch processing
    - Configurable retry logic

    Implements EmbeddingProvider protocol for use with MemoryServicePG.

    Usage:
        # OpenAI (production)
        service = EmbeddingService(provider="openai")

        # Mock (testing)
        service = EmbeddingService(provider="mock")

        # With caching
        service = EmbeddingService(provider="openai", cache_enabled=True)

        # Generate embedding
        embedding = await service.embed("Some text")
    """

    def __init__(
        self,
        provider: str = "openai",
        cache_enabled: bool = True,
        dimension: int | None = None,
        max_batch_size: int = 100,
        max_retries: int = 3,
        model: str | None = None,
        **kwargs,
    ):
        """Initialize embedding service.

        Args:
            provider: Provider name ("openai", "mock", "voyage", or model name like "voyage-3")
            cache_enabled: Enable content-based caching (default True)
            dimension: Override dimension (only for mock provider)
            max_batch_size: Maximum texts per batch API call
            max_retries: Maximum retry attempts for transient errors
            model: Model name for provider (e.g., "voyage-3", "voyage-code-3")
            **kwargs: Additional provider-specific arguments
        """
        self.cache_enabled = cache_enabled
        self._cache: dict[str, list[float]] = {}
        self._cache_lock = asyncio.Lock()
        self.max_batch_size = max_batch_size
        self.max_retries = max_retries

        # Initialize provider
        if provider == "openai":
            self._provider = OpenAIEmbeddingProvider(
                max_batch_size=max_batch_size,
                max_retries=max_retries,
            )
        elif provider == "mock":
            dim = dimension if dimension is not None else MockEmbeddingProvider.DEFAULT_DIMENSION
            self._provider = MockEmbeddingProvider(dimension=dim)
        elif provider == "voyage":
            voyage_model = model if model is not None else "voyage-3"
            self._provider = VoyageEmbeddingProvider(
                model=voyage_model,
                max_batch_size=max_batch_size,
                max_retries=max_retries,
            )
        elif provider.startswith("voyage-"):
            # Allow provider="voyage-3" shorthand
            self._provider = VoyageEmbeddingProvider(
                model=provider,
                max_batch_size=max_batch_size,
                max_retries=max_retries,
            )
        elif provider == "local":
            local_model = model if model is not None else "BAAI/bge-large-en-v1.5"
            device = kwargs.get("device", None)
            self._provider = LocalEmbeddingProvider(model=local_model, device=device)
        else:
            raise ValueError(f"Unknown provider: {provider}")

    async def embed(self, text: str) -> list[float]:
        """Generate embedding for text with optional caching.

        Args:
            text: Text to embed

        Returns:
            Embedding vector
        """
        if self.cache_enabled:
            cache_key = self._cache_key(text)
            async with self._cache_lock:
                if cache_key in self._cache:
                    return self._cache[cache_key]

        embedding = await self._provider.embed(text)

        if self.cache_enabled:
            async with self._cache_lock:
                self._cache[self._cache_key(text)] = embedding

        return embedding

    async def embed_batch(self, texts: list[str]) -> list[list[float]]:
        """Generate embeddings for multiple texts.

        Uses caching for already-seen texts and batches remaining.

        Args:
            texts: List of texts to embed

        Returns:
            List of embedding vectors (same order as input)
        """
        if not texts:
            return []

        results: list[list[float] | None] = [None] * len(texts)
        texts_to_embed: list[tuple[int, str]] = []

        # Check cache first
        async with self._cache_lock:
            for i, text in enumerate(texts):
                if self.cache_enabled:
                    cache_key = self._cache_key(text)
                    if cache_key in self._cache:
                        results[i] = self._cache[cache_key]
                        continue
                texts_to_embed.append((i, text))

        # Embed remaining texts (outside lock - allows concurrent API calls)
        if texts_to_embed:
            indices, remaining_texts = zip(*texts_to_embed)
            new_embeddings = await self._provider.embed_batch(list(remaining_texts))

            async with self._cache_lock:
                for idx, text, embedding in zip(indices, remaining_texts, new_embeddings):
                    results[idx] = embedding
                    if self.cache_enabled:
                        self._cache[self._cache_key(text)] = embedding

        # All results should be filled now
        return [r for r in results if r is not None]

    @property
    def dimension(self) -> int:
        """Get embedding dimension from provider."""
        return self._provider.dimension

    def _cache_key(self, text: str) -> str:
        """Generate cache key from text content hash.

        Args:
            text: Text to hash

        Returns:
            SHA-256 hash of text
        """
        return hashlib.sha256(text.encode()).hexdigest()

    def clear_cache(self) -> None:
        """Clear the embedding cache."""
        self._cache.clear()

    def cache_size(self) -> int:
        """Get number of cached embeddings."""
        return len(self._cache)

    async def aclose(self) -> None:
        """Close the underlying provider's client."""
        if hasattr(self._provider, "aclose"):
            await self._provider.aclose()

    async def __aenter__(self) -> EmbeddingService:
        """Enter async context manager."""
        return self

    async def __aexit__(self, *args) -> None:
        """Exit async context manager and close provider."""
        await self.aclose()
