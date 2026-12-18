
import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { getCurrentPlan, hasFeature, planAllows } from "@/lib/feature-permissions";

type Song = {
  id: string;
  catalog_id: string;
  title: string;
  isrc: string | null;
};

type Invite = {
  id: string;
  song_id: string;
  email: string;
  role: string;
  status: string;
  created_at: string;
  expires_at: string;
};

type Assignment = {
  song_id: string;
  collaborator_id: string;
};

const navigation = [
  ["Dashboard", "/dashboard"],
  ["Works", "/works"],
  ["Statements", "/upload"],
  ["Collaborations", "/collaborations"],
  ["Splits", "/splits"],
  ["Audit Flags", "/auditflags"],
  ["Payouts", "/payouts"],
];

const panel =
  "rounded-3xl border border-white/10 bg-[#121214] p-6";

const field =
  "w-full rounded-xl border border-white/10 bg-black p-3 text-white outline-none focus:border-purple-500";

const primary =
  "rounded-xl bg-gradient-to-r from-purple-700 to-purple-500 px-5 py-3 font-medium text-white hover:opacity-90 disabled:opacity-50";

export default function CollaborationsPage() {
  const [supabase] = useState(() => createClient());

  const [songs, setSongs] = useState<Song[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [userId, setUserId] = useState("");
  const [search, setSearch] = useState("");
  const [selectedSong, setSelectedSong] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("producer");
  const [modal, setModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [manageEnabled, setManageEnabled] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function loadData() {
    setLoading(true);
    setError("");

    try {
      const { data: auth, error: authError } =
        await supabase.auth.getUser();

      if (authError || !auth.user) {
        window.location.href = "/login";
        return;
      }

      const plan = await getCurrentPlan(supabase);
      if (!planAllows(plan, "basicCollaboration")) {
        window.location.href = "/pricing";
        return;
      }
      setManageEnabled(planAllows(plan, "manageCollaboration"));
      setUserId(auth.user.id);

      const { data: catalogs, error: catalogError } =
        await supabase
          .from("catalogs")
          .select("id")
          .eq("owner_id", auth.user.id);

      if (catalogError) throw catalogError;

      const catalogIds = (catalogs || []).map(
        (catalog) => catalog.id
      );

      if (!catalogIds.length) {
        setSongs([]);
        setInvites([]);
        setAssignments([]);
        return;
      }

      const { data: songData, error: songError } =
        await supabase
          .from("songs")
          .select("id,catalog_id,title,isrc")
          .in("catalog_id", catalogIds)
          .order("title");

      if (songError) throw songError;

      const songList = songData || [];
      setSongs(songList);

      const songIds = songList.map((song) => song.id);

      if (!songIds.length) {
        setInvites([]);
        setAssignments([]);
        return;
      }

      const [inviteResult, assignmentResult] =
        await Promise.all([
          supabase
            .from("collaboration_invites")
            .select(
              "id,song_id,email,role,status,created_at,expires_at"
            )
            .in("song_id", songIds)
            .order("created_at", { ascending: false }),

          supabase
            .from("song_collaborators")
            .select("song_id,collaborator_id")
            .in("song_id", songIds),
        ]);

      if (inviteResult.error) throw inviteResult.error;
      if (assignmentResult.error) throw assignmentResult.error;

      setInvites(inviteResult.data || []);
      setAssignments(assignmentResult.data || []);
    } catch (err: unknown) {
      setError(
        (err as { message?: string })?.message ||
          "Unable to load collaborations."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  const pendingInvites = invites.filter(
    (invite) =>
      invite.status === "pending" &&
      new Date(invite.expires_at).getTime() > Date.now()
  );

  const activeProjects = new Set(
    assignments.map((item) => item.song_id)
  ).size;

  const collaboratorCount = new Set(
    assignments.map((item) => item.collaborator_id)
  ).size;

  const filteredSongs = songs.filter((song) =>
    song.title.toLowerCase().includes(search.toLowerCase())
  );

  function openInvite(songId = "") {
    if (!manageEnabled) return;
    setSelectedSong(songId);
    setEmail("");
    setRole("producer");
    setError("");
    setMessage("");
    setModal(true);
  }

  async function createInvite(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (saving || !manageEnabled) return;

    setError("");
    setMessage("");

    const normalizedEmail = email.trim().toLowerCase();

    if (!selectedSong || !normalizedEmail || !userId) {
      setError("Please select a song and enter an email.");
      return;
    }

    if (!songs.some((song) => song.id === selectedSong)) {
      setError("Invalid song selection.");
      return;
    }

    const duplicate = pendingInvites.some(
      (invite) =>
        invite.song_id === selectedSong &&
        invite.email.toLowerCase() === normalizedEmail
    );

    if (duplicate) {
      setError("An active invitation already exists.");
      return;
    }

    setSaving(true);

    try {
      if (!(await hasFeature(supabase, "manageCollaboration"))) {
        setManageEnabled(false);
        setModal(false);
        setError("Invitations require an active Pro or Teams plan.");
        return;
      }

      const { error: insertError } = await supabase
        .from("collaboration_invites")
        .insert({
          song_id: selectedSong,
          invited_by: userId,
          email: normalizedEmail,
          role,
          status: "pending",
        });

      if (insertError) throw insertError;

      setModal(false);
      setMessage(
        "Invitation saved successfully. Email delivery is not yet connected."
      );

      await loadData();
    } catch (err: unknown) {
      setError(
        (err as { message?: string })?.message ||
          "Unable to create invitation."
      );
    } finally {
      setSaving(false);
    }
  }

  const metrics = [
    {
      label: "Collaborators",
      value: collaboratorCount,
      description: "Assigned to songs",
    },
    {
      label: "Pending invitations",
      value: pendingInvites.length,
      description: "Unexpired invitations",
    },
    {
      label: "Active projects",
      value: activeProjects,
      description: "Songs with collaborators",
    },
    {
      label: "Catalog songs",
      value: songs.length,
      description: "Available workspaces",
    },
  ];

  return (
    <main className="min-h-screen bg-[#070709] p-6 text-white md:p-10">
      <header className="mb-10 flex flex-wrap items-center justify-between gap-5">
        <div>
          <p className="mb-2 text-xs uppercase tracking-[0.3em] text-purple-300">
            Rights management
          </p>

          <h1 className="text-4xl font-bold">
            Collaborations
          </h1>

          <p className="mt-3 text-white/50">
            Manage your creative partnerships and music rights.
          </p>
        </div>

        <button
          className={primary}
          onClick={() => openInvite()}
          disabled={!manageEnabled || !songs.length || loading}
        >
          + Invite collaborator
        </button>
      </header>

      {!loading && !manageEnabled && !error && (
        <p className="mb-6 text-sm text-purple-200">
          Starter includes basic collaboration tracking.{" "}
          <Link href="/pricing" className="underline">Pro and Teams unlock invitations.</Link>
        </p>
      )}

      <div className="flex flex-col gap-8 lg:flex-row">
        <aside className="h-fit w-full rounded-3xl border border-white/10 bg-[#0e0e11] p-4 lg:w-64 lg:shrink-0">
          <div className="mb-5 flex items-center gap-4 rounded-2xl border border-white/10 p-5">
            <img
              src="/logo.png"
              alt="Royelle"
              className="h-10 w-10 object-contain"
            />

            <div>
              <h2 className="text-xl font-bold">Royelle</h2>
              <p className="text-xs uppercase tracking-widest text-purple-300">
                Royalty Intelligence
              </p>
            </div>
          </div>

          <nav className="space-y-2">
            {navigation.map(([label, href]) => (
              <Link
                key={href}
                href={href}
                className={`block rounded-xl border px-4 py-3 ${
                  href === "/collaborations"
                    ? "border-purple-500/30 bg-purple-500/15 text-white"
                    : "border-white/5 bg-white/[0.02] text-white/60 hover:bg-white/5"
                }`}
              >
                {label}
              </Link>
            ))}
          </nav>
        </aside>

        <section className="min-w-0 flex-1 space-y-6">
          {error && !modal && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-red-300">
              {error}
            </div>
          )}

          {message && (
            <div className="rounded-xl border border-green-500/30 bg-green-500/10 p-4 text-green-300">
              {message}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map((metric) => (
              <div key={metric.label} className={panel}>
                <p className="text-xs uppercase tracking-widest text-white/40">
                  {metric.label}
                </p>

                <p className="my-4 text-4xl font-bold">
                  {loading ? "—" : metric.value}
                </p>

                <p className="text-sm text-white/40">
                  {metric.description}
                </p>

                <div className="mt-5 h-px bg-gradient-to-r from-purple-500/50 to-transparent" />
              </div>
            ))}
          </div>

          <section className={panel}>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold">
                  Song workspaces
                </h2>

                <p className="mt-2 text-sm text-white/50">
                  Manage collaborations across your catalog.
                </p>
              </div>

              <input
                className={`${field} sm:w-56`}
                placeholder="Search songs..."
                value={search}
                onChange={(event) =>
                  setSearch(event.target.value)
                }
              />
            </div>

            {loading ? (
              <p className="py-10 text-center text-white/40">
                Loading your catalog...
              </p>
            ) : filteredSongs.length === 0 ? (
              <p className="py-10 text-center text-white/40">
                No songs found.
              </p>
            ) : (
              <div className="grid gap-4 xl:grid-cols-2">
                {filteredSongs.map((song) => (
                  <article
                    key={song.id}
                    className="rounded-2xl border border-white/10 bg-black/20 p-5"
                  >
                    <div className="flex items-center gap-4">
                      <div className="rounded-2xl bg-purple-500/10 p-4 text-xl text-purple-300">
                        ?
                      </div>

                      <div>
                        <h3 className="text-lg font-semibold">
                          {song.title}
                        </h3>

                        <p className="text-sm text-white/40">
                          {song.isrc || "No ISRC registered"}
                        </p>
                      </div>
                    </div>

                    <div className="my-5 border-t border-white/10" />

                    <div className="space-y-3 text-sm">
                      <div className="flex justify-between">
                        <span className="text-white/50">
                          Collaborators
                        </span>

                        <span>
                          {
                            assignments.filter(
                              (item) =>
                                item.song_id === song.id
                            ).length
                          }
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-white/50">
                          Pending invitations
                        </span>

                        <span className="text-purple-300">
                          {
                            pendingInvites.filter(
                              (item) =>
                                item.song_id === song.id
                            ).length
                          }
                        </span>
                      </div>
                    </div>

                    <button
                      onClick={() => openInvite(song.id)}
                      disabled={!manageEnabled}
                      className="mt-6 w-full rounded-xl border border-purple-500/30 bg-purple-500/10 py-3 hover:bg-purple-500/20"
                    >
                      + Invite collaborator
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className={panel}>
            <h2 className="text-xl font-semibold">
              Invitation activity
            </h2>

            <p className="mb-6 mt-2 text-sm text-white/50">
              Track invitations created for your songs.
            </p>

            {invites.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 p-10 text-center text-white/40">
                No invitations created yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-white/40">
                    <tr>
                      {[
                        "Song",
                        "Email",
                        "Role",
                        "Status",
                        "Expires",
                      ].map((heading) => (
                        <th
                          key={heading}
                          className="p-3 font-medium"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>

                  <tbody>
                    {invites.map((invite) => {
                      const expired =
                        invite.status === "pending" &&
                        new Date(
                          invite.expires_at
                        ).getTime() <= Date.now();

                      return (
                        <tr
                          key={invite.id}
                          className="border-t border-white/10"
                        >
                          <td className="p-3">
                            {songs.find(
                              (song) =>
                                song.id === invite.song_id
                            )?.title || "Unknown song"}
                          </td>

                          <td className="p-3">
                            {invite.email}
                          </td>

                          <td className="p-3 capitalize">
                            {invite.role}
                          </td>

                          <td className="p-3">
                            <span className="rounded-full bg-purple-500/10 px-3 py-1 capitalize text-purple-300">
                              {expired
                                ? "expired"
                                : invite.status}
                            </span>
                          </td>

                          <td className="p-3 text-white/50">
                            {new Date(
                              invite.expires_at
                            ).toLocaleDateString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={panel}>
            <p className="mb-2 text-xs uppercase tracking-widest text-purple-300">
              In development
            </p>

            <h2 className="mb-6 text-xl font-semibold">
              Agreements & payments
            </h2>

            <div className="grid gap-4 md:grid-cols-3">
              {[
                [
                  "Digital split sheets",
                  "Manage master and publishing ownership.",
                ],
                [
                  "Electronic signatures",
                  "Send and track contracts through DocuSign.",
                ],
                [
                  "Collaborator payouts",
                  "Allocate earnings and track payments.",
                ],
              ].map(([title, description]) => (
                <div
                  key={title}
                  className="rounded-2xl border border-white/10 bg-black/20 p-5"
                >
                  <p className="mb-4 text-xs text-purple-300">
                    Coming soon
                  </p>

                  <h3 className="font-semibold">
                    {title}
                  </h3>

                  <p className="mt-3 text-sm text-white/40">
                    {description}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </section>
      </div>

      {modal && manageEnabled && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-heading"
            className="w-full max-w-lg rounded-3xl border border-purple-500/20 bg-[#121214] p-7"
          >
            <div className="mb-6 flex items-center justify-between">
              <h2
                id="invite-heading"
                className="text-2xl font-bold"
              >
                Invite collaborator
              </h2>

              <button
                aria-label="Close"
                disabled={saving}
                onClick={() => setModal(false)}
                className="text-2xl text-white/50"
              >
                ×
              </button>
            </div>

            <form
              onSubmit={createInvite}
              className="space-y-5"
            >
              <div>
                <label
                  htmlFor="song"
                  className="mb-2 block text-sm text-white/60"
                >
                  Song
                </label>

                <select
                  id="song"
                  className={field}
                  value={selectedSong}
                  required
                  onChange={(event) =>
                    setSelectedSong(event.target.value)
                  }
                >
                  <option value="">
                    Select a song
                  </option>

                  {songs.map((song) => (
                    <option
                      key={song.id}
                      value={song.id}
                    >
                      {song.title}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="email"
                  className="mb-2 block text-sm text-white/60"
                >
                  Collaborator email
                </label>

                <input
                  id="email"
                  type="email"
                  className={field}
                  placeholder="collaborator@example.com"
                  required
                  value={email}
                  onChange={(event) =>
                    setEmail(event.target.value)
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="role"
                  className="mb-2 block text-sm text-white/60"
                >
                  Collaborator role
                </label>

                <select
                  id="role"
                  className={field}
                  value={role}
                  onChange={(event) =>
                    setRole(event.target.value)
                  }
                >
                  {[
                    "producer",
                    "artist",
                    "songwriter",
                    "composer",
                    "engineer",
                    "publisher",
                    "manager",
                    "collaborator",
                    "other",
                  ].map((item) => (
                    <option key={item} value={item}>
                      {item.charAt(0).toUpperCase() +
                        item.slice(1)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-xl border border-purple-500/20 bg-purple-500/10 p-4 text-sm text-purple-200">
                Invitations are saved to your catalog.
                Email delivery will be enabled after
                Resend is connected.
              </div>

              {error && (
                <p className="text-sm text-red-400">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={saving}
                className={`${primary} w-full`}
              >
                {saving
                  ? "Creating invitation..."
                  : "Create invitation"}
              </button>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
