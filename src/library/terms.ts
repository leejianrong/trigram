import "../styles/pages.css";

/**
 * /library-terms: the contributor terms, copied from ADR-0014 #3. DRAFT: written by the team, not by a lawyer, and not yet approved
 * (ADR-0014 is Proposed). Do not treat as legal advice. Static copy, one lazy chunk.
 */
export function mountLibraryTerms(host: HTMLElement): void {
  host.classList.add("compose");
  host.innerHTML = `<article class="composer about-ai">
    <h1>Library terms <span class="draft">DRAFT</span></h1>
    <p class="hint"><strong>Draft, not legal advice.</strong> This text is waiting for review and may change before real contributors see it.</p>
    <p>When you add an asset to the library, you license it to everyone under the Creative Commons licence you picked, which is CC BY 4.0 unless you changed it. That means anyone can use it, change it and put it in their own worlds, including for money, as long as they credit you. The licence cannot be taken back for copies already made. You can stop adding new versions at any time, and you can ask us to remove an asset; we will stop showing and serving it and worlds built from it will be rebuilt without it, but copies people have already downloaded or built into worlds they saved stay under the licence they got.</p>
    <p>Only add things you made or have the right to license this way. Do not add other people's work, work you copied from elsewhere, or things with a licence that does not allow it. If you do, we will remove it, and you are responsible for it.</p>
    <p>We show your name and the credit line you gave next to the asset and in the credits of every world built with it. We do not promise that nobody will copy the files you add. Anyone who can view an asset in their browser can save the file; this is true of every 3D site.</p>
    <p><a href="/library">Back to the library</a></p>
  </article>`;
}
