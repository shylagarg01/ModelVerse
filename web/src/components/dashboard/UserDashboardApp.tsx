import { useEffect, useState } from "react";
import {
  User as UserIcon,
  ShoppingBag,
  Package,
  Sparkles,
  ArrowRight,
  ExternalLink,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Clock3,
  Box,
  Compass,
  ArrowUpRight,
  Download,
  FileArchive,
  RefreshCw,
} from "lucide-react";

interface UserProfile {
  id: number;
  email: string;
  role: "user" | "seller" | "admin";
  created_at?: number;
}

interface Purchase {
  purchase_id: number;
  amount_cents: number;
  currency?: string;
  status: string;
  payment_provider?: "simulated" | "razorpay" | "free";
  created_at: number;
  listing_id: number;
  title: string;
  thumbnail_url: string | null;
  download_url: string | null;
  download_count?: number;
  seller_email: string;
}

interface SellerApplication {
  id: number;
  business_name: string;
  description: string;
  status: "pending" | "approved" | "rejected";
  created_at: number;
  reviewed_at?: number | null;
}

interface DownloadRecord {
  id: number;
  asset_id: string;
  asset_title: string;
  provider: string | null;
  asset_type: string | null;
  format: string | null;
  resolution: string | null;
  download_type: "redirect" | "zip";
  created_at: number;
}

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

export default function UserDashboardApp() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [application, setApplication] = useState<SellerApplication | null>(null);
  const [downloads, setDownloads] = useState<DownloadRecord[]>([]);
  const [downloadsTotal, setDownloadsTotal] = useState(0);
  const [downloadsLoading, setDownloadsLoading] = useState(false);
  const [downloadsError, setDownloadsError] = useState<string | null>(null);
    // Image-to-3D generation state
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [generating3D, setGenerating3D] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [generatedModelUrl, setGeneratedModelUrl] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "purchases" | "downloads" | "seller_app">(() => {
    if (typeof window !== "undefined") {
      const tab = new URLSearchParams(window.location.search).get("tab");
      if (tab === "seller_app" || tab === "downloads" || tab === "purchases" || tab === "overview") {
        return tab;
      }
    }
    return "overview";
  });

  function switchTab(tab: "overview" | "purchases" | "downloads" | "seller_app") {
    setActiveTab(tab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (tab === "overview") {
        url.searchParams.delete("tab");
      } else {
        url.searchParams.set("tab", tab);
      }
      window.history.replaceState({}, "", url.toString());
    }
  }

  // Seller application form state
  const [businessName, setBusinessName] = useState("");
  const [appDescription, setAppDescription] = useState("");
  const [submittingApp, setSubmittingApp] = useState(false);
  const [appMessage, setAppMessage] = useState<{ text: string; error?: boolean } | null>(null);

  // Protected marketplace purchase download state
  const [downloadingPurchaseId, setDownloadingPurchaseId] = useState<number | null>(null);
  const [purchaseDownloadError, setPurchaseDownloadError] = useState<string | null>(null);

  async function checkAuthAndLoadData() {
    setLoading(true);
    try {
      const res = await fetch("/auth/me", { credentials: "include" });
      if (!res.ok) throw new Error("Auth check failed");
      const data = await res.json();

      if (!data.user) {
        window.location.href = "/auth/login?redirect=/dashboard";
        return;
      }
      setUser(data.user);

      // Load purchases
      try {
        const pRes = await fetch("/marketplace-api/my-purchases", { credentials: "include" });
        if (pRes.ok) {
          const pData = await pRes.json();
          setPurchases(pData.purchases ?? []);
        }
      } catch (err) {
        console.error("Error loading purchases:", err);
      }

      // Load seller application status
      try {
        const sRes = await fetch("/auth/seller/application", { credentials: "include" });
        if (sRes.ok) {
          const sData = await sRes.json();
          setApplication(sData.application ?? null);
        }
      } catch (err) {
        console.error("Error loading seller application:", err);
      }
    } catch {
      window.location.href = "/auth/login?redirect=/dashboard";
    } finally {
      setLoading(false);
    }
  }

  async function loadDownloads() {
    setDownloadsLoading(true);
    setDownloadsError(null);
    try {
      const res = await fetch("/auth/my-downloads?limit=50", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load download history.");
      const data = await res.json();
      setDownloads(data.downloads ?? []);
      setDownloadsTotal(data.total ?? 0);
    } catch (err) {
      setDownloadsError(err instanceof Error ? err.message : "Failed to load download history.");
    } finally {
      setDownloadsLoading(false);
    }
  }

    async function handleGenerate3D() {
    if (!selectedImage || generating3D) return;

    setGenerating3D(true);
    setGenerationError(null);
    setGeneratedModelUrl(null);

    try {
      const formData = new FormData();
      formData.append("image", selectedImage);

      const response = await fetch("/v1/image-to-3d/generate", {
        method: "POST",
        headers: { "x-asset-client": "web" },
        body: formData,
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || `Generation failed (${response.status})`);
      }

      const blob = await response.blob();
      const modelUrl = URL.createObjectURL(blob);
      setGeneratedModelUrl(modelUrl);
    } catch (error) {
      setGenerationError(
        error instanceof Error ? error.message : "3D generation failed."
      );
    } finally {
      setGenerating3D(false);
    }
  }

  useEffect(() => {
    checkAuthAndLoadData();

    const handleUrlChange = () => {
      if (typeof window !== "undefined") {
        const tab = new URLSearchParams(window.location.search).get("tab");
        if (tab === "seller_app" || tab === "downloads" || tab === "purchases" || tab === "overview") {
          setActiveTab(tab);
        }
      }
    };

    window.addEventListener("popstate", handleUrlChange);
    return () => window.removeEventListener("popstate", handleUrlChange);
  }, []);

  // Load downloads when tab is first activated
  useEffect(() => {
    if (activeTab === "downloads" && downloads.length === 0 && !downloadsLoading && !downloadsError) {
      loadDownloads();
    }
  }, [activeTab]);

  async function handleApplySeller(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingApp(true);
    setAppMessage(null);

    try {
      const res = await fetch("/auth/seller/apply", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName: businessName.trim(),
          description: appDescription.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setAppMessage({ text: data.error || "Failed to submit application.", error: true });
        return;
      }

      setAppMessage({ text: "Your seller application has been submitted successfully for admin review!", error: false });
      setApplication({
        id: Date.now(),
        business_name: businessName,
        description: appDescription,
        status: "pending",
        created_at: Math.floor(Date.now() / 1000),
      });
      setBusinessName("");
      setAppDescription("");
    } catch {
      setAppMessage({ text: "Could not submit application. Check your connection.", error: true });
    } finally {
      setSubmittingApp(false);
    }
  }

  function extractDownloadFilename(headerValue: string | null, fallbackTitle: string): string {
    if (headerValue) {
      const match = /filename="?([^";\r\n]+)"?/i.exec(headerValue);
      if (match?.[1]) return match[1].trim();
    }
    const cleanTitle = fallbackTitle
      .trim()
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return cleanTitle || `purchase-asset`;
  }

  async function handleDownloadPurchase(purchase: Purchase) {
    if (purchase.status !== "completed" || !purchase.download_url) return;
    setDownloadingPurchaseId(purchase.purchase_id);
    setPurchaseDownloadError(null);

    try {
      const res = await fetch(purchase.download_url, {
        method: "GET",
        credentials: "include",
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPurchaseDownloadError(
          (data as { error?: string }).error || `Download failed (HTTP ${res.status}).`
        );
        return;
      }

      const blob = await res.blob();
      const filename = extractDownloadFilename(
        res.headers.get("content-disposition"),
        purchase.title
      );
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);

      setPurchases((prev) =>
        prev.map((item) =>
          item.purchase_id === purchase.purchase_id
            ? { ...item, download_count: (item.download_count ?? 0) + 1 }
            : item
        )
      );
    } catch {
      setPurchaseDownloadError("Connection error while downloading your purchased asset.");
    } finally {
      setDownloadingPurchaseId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="size-8 animate-spin rounded-full border-3 border-primary border-t-transparent"></div>
          <p className="text-sm text-muted-foreground">Loading your dashboard...</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  const completedPurchases = purchases.filter((p) => p.status === "completed");
  const razorpaySpent = completedPurchases
    .filter((p) => p.payment_provider === "razorpay")
    .reduce((acc, p) => acc + p.amount_cents, 0);
  const simulatedSpent = completedPurchases
    .filter((p) => (p.payment_provider ?? "simulated") === "simulated")
    .reduce((acc, p) => acc + p.amount_cents, 0);

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      {/* Top Welcome Header */}
      <div className="mb-8 flex flex-col justify-between gap-4 rounded-3xl border border-border/80 bg-card p-6 shadow-sm sm:flex-row sm:items-center sm:p-8">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <UserIcon size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-3xl">
                  User Dashboard
                </h1>
                <span className="rounded-full bg-primary/15 px-3 py-0.5 text-xs font-bold uppercase tracking-wide text-primary">
                  {user.role}
                </span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Signed in as <span className="font-semibold text-foreground">{user.email}</span>
              </p>
            </div>
          </div>
        </div>

        {/* Role Quick Links */}
        <div className="flex flex-wrap items-center gap-2.5">
          {user.role === "seller" && (
            <a
              href="/seller/dashboard"
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow-xs transition hover:opacity-95"
            >
              <span>Go to Seller Studio</span>
              <ArrowRight size={14} />
            </a>
          )}
          {user.role === "admin" && (
            <a
              href="/admin"
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow-xs transition hover:opacity-95"
            >
              <ShieldCheck size={16} />
              <span>Admin Panel</span>
              <ArrowRight size={14} />
            </a>
          )}
          <a
            href="/marketplace"
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground shadow-2xs transition hover:bg-accent"
          >
            <ShoppingBag size={14} className="text-primary" />
            <span>Marketplace</span>
          </a>
          <a
            href="/search"
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground shadow-2xs transition hover:bg-accent"
          >
            <Compass size={14} className="text-primary" />
            <span>Free 3D Assets</span>
          </a>
        </div>
      </div>

      {/* Stats Summary Cards */}
      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-semibold uppercase tracking-wider">Total Purchases</span>
            <Package size={18} className="text-primary" />
          </div>
          <p className="mt-2 text-2xl font-black text-foreground">{purchases.length}</p>
          <p className="mt-1 text-xs text-muted-foreground">Digital 3D assets in your library</p>
        </div>

        <div className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-semibold uppercase tracking-wider">Verified Spend</span>
            <ShoppingBag size={18} className="text-primary" />
          </div>
          <p className="mt-2 text-2xl font-black text-primary">{money(razorpaySpent)}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Razorpay INR · Simulated demo: {money(simulatedSpent)}
          </p>
        </div>

        <div className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-semibold uppercase tracking-wider">Creator Status</span>
            <Sparkles size={18} className="text-primary" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            {user.role === "seller" ? (
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-primary">
                <CheckCircle2 size={16} /> Approved Seller
              </span>
            ) : application?.status === "pending" ? (
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-amber-600 dark:text-amber-400">
                <Clock3 size={16} /> Pending Review
              </span>
            ) : application?.status === "rejected" ? (
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-destructive">
                <AlertCircle size={16} /> Rejected (Can Reapply)
              </span>
            ) : (
              <span className="text-sm font-bold text-muted-foreground">Standard User</span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {user.role === "seller"
              ? "Can publish & sell assets"
              : "Apply below to monetize 3D assets"}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="mb-6 flex gap-2 border-b border-border/80 pb-2 overflow-x-auto">
        <button
          onClick={() => switchTab("overview")}
          className={`rounded-xl px-4 py-2.5 text-xs font-bold transition shrink-0 ${
            activeTab === "overview"
              ? "bg-primary text-primary-foreground shadow-xs"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          Overview &amp; Shortcuts
        </button>

        <button
          onClick={() => switchTab("purchases")}
          className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition shrink-0 ${
            activeTab === "purchases"
              ? "bg-primary text-primary-foreground shadow-xs"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          <span>Purchase History</span>
          {purchases.length > 0 && (
            <span className="rounded-full bg-primary-foreground/20 px-2 py-0.5 text-[10px]">
              {purchases.length}
            </span>
          )}
        </button>

        <button
          onClick={() => switchTab("downloads")}
          className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition shrink-0 ${
            activeTab === "downloads"
              ? "bg-primary text-primary-foreground shadow-xs"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          <Download size={14} />
          <span>My Downloads</span>
          {downloadsTotal > 0 && (
            <span className="rounded-full bg-primary-foreground/20 px-2 py-0.5 text-[10px]">
              {downloadsTotal}
            </span>
          )}
        </button>

        <button
          onClick={() => switchTab("seller_app")}
          className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition shrink-0 ${
            activeTab === "seller_app"
              ? "bg-primary text-primary-foreground shadow-xs"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          <span>Become a Seller</span>
          {application?.status === "pending" && (
            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
              Pending
            </span>
          )}
        </button>
      </div>

      {/* Tab 1: Overview */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* Image to 3D Generator */}
          <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Sparkles size={20} />
              </div>
              <div>
                <h2 className="text-base font-bold text-foreground">Image to 3D Generator</h2>
                <p className="text-xs text-muted-foreground">
                  Convert a 2D image into a downloadable 3D model using TripoSR.
                </p>
              </div>
            </div>

            <div className="mt-5 grid gap-5 md:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-foreground">
                  Choose an image
                </label>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setSelectedImage(file);
                    setImagePreview(file ? URL.createObjectURL(file) : null);
                    setGeneratedModelUrl(null);
                    setGenerationError(null);
                  }}
                  className="mt-2 block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-primary"
                />

                {imagePreview && (
                  <img
                    src={imagePreview}
                    alt="Selected image preview"
                    className="mt-4 max-h-64 w-full rounded-xl border border-border object-contain"
                  />
                )}
              </div>

              <div className="flex flex-col justify-center">
                <p className="text-xs text-muted-foreground">
                  Upload a PNG, JPEG, or WebP image (maximum 10 MB). TripoSR will process it and return a GLB 3D model.
                </p>

                <button
                  type="button"
                  onClick={() => void handleGenerate3D()}
                  disabled={!selectedImage || generating3D}
                  className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-xs font-bold text-primary-foreground transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Sparkles size={16} />
                  {generating3D ? "Generating 3D Model..." : "Generate 3D Model"}
                </button>

                {generating3D && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Generation may take several minutes on CPU. Please keep this page open.
                  </p>
                )}

                {generationError && (
                  <p role="alert" className="mt-3 text-xs text-destructive">
                    {generationError}
                  </p>
                )}

                {generatedModelUrl && (
                  <a
                    href={generatedModelUrl}
                    download="modelverse-generated.glb"
                    className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-xs font-bold text-primary transition hover:bg-primary/20"
                  >
                    <Download size={16} />
                    Download 3D Model (.glb)
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-6 md:grid-cols-2">
          {/* Account Profile Details */}
          <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-xs">
            <h2 className="text-base font-bold text-foreground">Account Information</h2>
            <p className="mt-1 text-xs text-muted-foreground">Your verified ModelVerse profile details.</p>

            <div className="mt-5 space-y-3.5 text-sm">
              <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                <span className="text-muted-foreground">Account Email</span>
                <span className="font-semibold text-foreground">{user.email}</span>
              </div>
              <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                <span className="text-muted-foreground">Assigned Role</span>
                <span className="font-semibold capitalize text-primary">{user.role}</span>
              </div>
              <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                <span className="text-muted-foreground">User ID</span>
                <span className="font-mono text-xs text-muted-foreground">#{user.id}</span>
              </div>
              {user.created_at && (
                <div className="flex items-center justify-between pb-1">
                  <span className="text-muted-foreground">Registered</span>
                  <span className="text-xs text-foreground">
                    {new Date(user.created_at * 1000).toLocaleDateString()}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Quick Platform Actions */}
          <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-xs">
            <h2 className="text-base font-bold text-foreground">Quick Shortcuts</h2>
            <p className="mt-1 text-xs text-muted-foreground">Jump directly to your favorite creative tools.</p>

            <div className="mt-5 grid gap-2.5">
              <a
                href="/search"
                className="group flex items-center justify-between rounded-xl border border-border p-3.5 transition hover:border-primary/50 hover:bg-accent"
              >
                <div className="flex items-center gap-3">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Compass size={18} />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-foreground group-hover:text-primary transition">
                      Explore Free 3D Assets
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Search models, textures, materials and HDRIs
                    </p>
                  </div>
                </div>
                <ArrowRight size={16} className="text-muted-foreground group-hover:text-primary transition" />
              </a>

              <a
                href="/editor"
                className="group flex items-center justify-between rounded-xl border border-border p-3.5 transition hover:border-primary/50 hover:bg-accent"
              >
                <div className="flex items-center gap-3">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Box size={18} />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-foreground group-hover:text-primary transition">
                      Open 3D Browser Studio
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Inspect, light, transform, and render 3D assets in WebGL
                    </p>
                  </div>
                </div>
                <ArrowRight size={16} className="text-muted-foreground group-hover:text-primary transition" />
              </a>

              <a
                href="/marketplace"
                className="group flex items-center justify-between rounded-xl border border-border p-3.5 transition hover:border-primary/50 hover:bg-accent"
              >
                <div className="flex items-center gap-3">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <ShoppingBag size={18} />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-foreground group-hover:text-primary transition">
                      Creator Marketplace
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Discover original models, stylized kits and direct downloads
                    </p>
                  </div>
                </div>
                <ArrowRight size={16} className="text-muted-foreground group-hover:text-primary transition" />
              </a>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* Tab 2: Purchase History */}
      {activeTab === "purchases" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-foreground">Your Purchased 3D Assets</h2>
              <p className="text-xs text-muted-foreground">
                Assets acquired via the ModelVerse marketplace. Protected downloads verify ownership before delivery.
              </p>
            </div>
            <a
              href="/marketplace"
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground shadow-xs transition hover:opacity-95"
            >
              <ShoppingBag size={14} />
              <span>Browse Marketplace</span>
            </a>
          </div>

          {purchaseDownloadError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs text-destructive"
            >
              <div className="flex items-center gap-2">
                <AlertCircle size={16} className="shrink-0" />
                <span>{purchaseDownloadError}</span>
              </div>
              <button
                type="button"
                onClick={() => setPurchaseDownloadError(null)}
                className="font-bold hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {purchases.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-card p-12 text-center">
              <Package size={36} className="mx-auto text-muted-foreground/60" />
              <h3 className="mt-3 text-base font-bold text-foreground">No purchases yet</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                You haven't purchased any assets yet. Visit the creator marketplace to test simulated checkouts.
              </p>
              <a
                href="/marketplace"
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-xs transition hover:opacity-95"
              >
                <span>Explore Marketplace</span>
                <ArrowRight size={14} />
              </a>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {purchases.map((p) => (
                <div
                  key={p.purchase_id}
                  className="flex flex-col justify-between overflow-hidden rounded-2xl border border-border/80 bg-card p-4 shadow-xs"
                >
                  <div>
                    <div className="relative aspect-video overflow-hidden rounded-xl bg-muted">
                      {p.thumbnail_url ? (
                        <img
                          src={p.thumbnail_url}
                          alt={p.title}
                          className="size-full object-cover"
                        />
                      ) : (
                        <div className="flex size-full items-center justify-center text-muted-foreground">
                          <Box size={28} className="text-primary/60" />
                        </div>
                      )}
                      <span
                        className={`absolute right-2.5 top-2.5 rounded-md bg-background/90 px-2 py-0.5 text-[10px] font-bold backdrop-blur-sm ${
                          p.status === "completed" ? "text-primary" : "text-destructive"
                        }`}
                      >
                        {p.status === "completed"
                          ? p.payment_provider === "free"
                            ? "Free Claim"
                            : p.payment_provider === "razorpay"
                              ? "Paid"
                              : "Demo"
                          : p.status.toUpperCase()}
                      </span>
                    </div>

                    <h4 className="mt-3 truncate text-sm font-bold text-foreground" title={p.title}>
                      {p.title}
                    </h4>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Seller: <span className="text-foreground">{p.seller_email}</span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      Date: {new Date(p.created_at * 1000).toLocaleDateString()}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-border/60 pt-3">
                    <span className="font-bold text-primary">{money(p.amount_cents)}</span>
                    {p.status === "completed" && p.download_url ? (
                      <button
                        type="button"
                        onClick={() => void handleDownloadPurchase(p)}
                        disabled={downloadingPurchaseId === p.purchase_id}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 border border-primary/20 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary/20 transition disabled:opacity-60"
                      >
                        <Download size={12} />
                        <span>
                          {downloadingPurchaseId === p.purchase_id ? "Downloading..." : "Download Asset"}
                        </span>
                      </button>
                    ) : (
                      <span className="rounded-lg border border-destructive/20 bg-destructive/10 px-2.5 py-1 text-[11px] font-semibold text-destructive">
                        {p.status === "refunded" ? "Refunded" : "Unavailable"}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: My Downloads */}
      {activeTab === "downloads" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-foreground">My Download History</h2>
              <p className="text-xs text-muted-foreground">
                All assets you have downloaded through ModelVerse. {downloadsTotal > 0 && `${downloadsTotal} total records.`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <a
                href="/search"
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground shadow-xs transition hover:opacity-95"
              >
                <Compass size={14} />
                <span>Find More Assets</span>
              </a>
              <button
                onClick={loadDownloads}
                disabled={downloadsLoading}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground shadow-xs transition hover:bg-accent disabled:opacity-50"
              >
                <RefreshCw size={14} className={downloadsLoading ? "animate-spin" : ""} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* Loading state */}
          {downloadsLoading && (
            <div className="flex items-center justify-center rounded-2xl border border-border bg-card p-12">
              <div className="flex flex-col items-center gap-3">
                <div className="size-8 animate-spin rounded-full border-3 border-primary border-t-transparent"></div>
                <p className="text-sm text-muted-foreground">Loading download history…</p>
              </div>
            </div>
          )}

          {/* Error state */}
          {downloadsError && !downloadsLoading && (
            <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6 text-center">
              <AlertCircle size={32} className="mx-auto text-destructive" />
              <h3 className="mt-2 text-sm font-bold text-foreground">Failed to load download history</h3>
              <p className="mt-1 text-xs text-muted-foreground">{downloadsError}</p>
              <button
                onClick={loadDownloads}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-95 transition"
              >
                <RefreshCw size={14} /> Try Again
              </button>
            </div>
          )}

          {/* Empty state */}
          {!downloadsLoading && !downloadsError && downloads.length === 0 && (
            <div className="rounded-2xl border border-dashed border-border bg-card p-12 text-center">
              <Download size={36} className="mx-auto text-muted-foreground/60" />
              <h3 className="mt-3 text-base font-bold text-foreground">No downloads yet</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Assets you download through ModelVerse will appear here.
              </p>
              <a
                href="/search"
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-xs transition hover:opacity-95"
              >
                <span>Explore Free 3D Assets</span>
                <ArrowRight size={14} />
              </a>
            </div>
          )}

          {/* Download records */}
          {!downloadsLoading && !downloadsError && downloads.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border/80 bg-card">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/40 font-bold uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="p-3.5">Asset</th>
                    <th className="p-3.5">Provider</th>
                    <th className="p-3.5">Type</th>
                    <th className="p-3.5">Format</th>
                    <th className="p-3.5">Resolution</th>
                    <th className="p-3.5">Kind</th>
                    <th className="p-3.5">Date</th>
                    <th className="p-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {downloads.map((d) => (
                    <tr key={d.id} className="hover:bg-accent/40 transition">
                      <td className="p-3.5">
                        <span className="font-semibold text-foreground line-clamp-1" title={d.asset_title}>
                          {d.asset_title}
                        </span>
                        <span className="block font-mono text-[10px] text-muted-foreground">{d.asset_id}</span>
                      </td>
                      <td className="p-3.5 text-muted-foreground capitalize">{d.provider ?? "—"}</td>
                      <td className="p-3.5 text-muted-foreground capitalize">{d.asset_type ?? "—"}</td>
                      <td className="p-3.5 text-muted-foreground font-mono">{d.format ?? "auto"}</td>
                      <td className="p-3.5 text-muted-foreground font-mono">{d.resolution ?? "auto"}</td>
                      <td className="p-3.5">
                        <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                          d.download_type === "zip"
                            ? "bg-primary/10 text-primary"
                            : "bg-muted text-muted-foreground"
                        }`}>
                          {d.download_type === "zip" ? <FileArchive size={10} /> : <ExternalLink size={10} />}
                          {d.download_type === "zip" ? "ZIP" : "Redirect"}
                        </span>
                      </td>
                      <td className="p-3.5 text-muted-foreground">
                        {new Date(d.created_at * 1000).toLocaleDateString()}
                      </td>
                      <td className="p-3.5 text-right">
                        <a
                          href={`/search?asset=${encodeURIComponent(d.asset_id)}`}
                          className="inline-flex items-center gap-1 rounded-lg bg-primary/10 border border-primary/20 px-2.5 py-1.5 text-[11px] font-bold text-primary hover:bg-primary/20 transition"
                        >
                          <Download size={11} />
                          Download Again
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Seller Application */}
      {activeTab === "seller_app" && (
        <div className="mx-auto max-w-2xl">
          {user.role === "seller" || user.role === "admin" ? (
            <div className="rounded-2xl border border-primary/30 bg-primary/10 p-6 text-center">
              <CheckCircle2 size={40} className="mx-auto text-primary" />
              <h3 className="mt-3 text-lg font-bold text-foreground">
                You are an approved creator!
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Your account has full seller privileges. You can publish, edit, and manage 3D asset listings.
              </p>
              <a
                href="/seller/dashboard"
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-xs font-bold text-primary-foreground shadow-xs transition hover:opacity-95"
              >
                <span>Open Seller Studio</span>
                <ArrowRight size={14} />
              </a>
            </div>
          ) : application?.status === "pending" ? (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 text-center">
              <Clock3 size={40} className="mx-auto text-amber-600 dark:text-amber-400" />
              <h3 className="mt-3 text-lg font-bold text-foreground">
                Seller Application Under Review
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Your application for <span className="font-semibold text-foreground">{application.business_name}</span> is currently being evaluated by administrators.
              </p>
              <div className="mt-4 rounded-xl border border-amber-500/20 bg-card p-4 text-left text-xs">
                <span className="font-semibold text-muted-foreground">Submitted proposal:</span>
                <p className="mt-1 text-foreground">{application.description}</p>
                <p className="mt-2 text-[10px] text-muted-foreground">
                  Applied on: {new Date(application.created_at * 1000).toLocaleString()}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-xs sm:p-8">
              <div className="mb-6">
                <h3 className="text-xl font-bold text-foreground">Apply to Become a Creator</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Publish original 3D models, textures, materials, and game kits on ModelVerse.
                </p>
                {application?.status === "rejected" && (
                  <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                    Your previous application was not accepted. You may review your information and re-apply below.
                  </div>
                )}
                {application?.status === "approved" && user.role === "user" && (
                  <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                    Your account role was updated to standard user by an administrator. You may submit a new seller application below.
                  </div>
                )}
              </div>

              {appMessage && (
                <div
                  className={`mb-4 rounded-xl border p-3 text-xs font-semibold ${
                    appMessage.error
                      ? "border-destructive/30 bg-destructive/10 text-destructive"
                      : "border-primary/30 bg-primary/10 text-primary"
                  }`}
                >
                  {appMessage.text}
                </div>
              )}

              <form onSubmit={handleApplySeller} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-foreground">
                    Business / Studio / Creator Name
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    placeholder="e.g. PolyCraft Studios"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground">
                    Creator Profile &amp; Asset Types
                  </label>
                  <textarea
                    required
                    rows={4}
                    maxLength={1000}
                    placeholder="Describe the 3D assets you intend to sell (e.g. low-poly game models, PBR textures, modular dungeon kits)..."
                    value={appDescription}
                    onChange={(e) => setAppDescription(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingApp}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-xs font-bold text-primary-foreground shadow-xs transition hover:opacity-95 disabled:opacity-50"
                >
                  {submittingApp ? "Submitting Application..." : "Submit Seller Application"}
                  <ArrowUpRight size={14} />
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
