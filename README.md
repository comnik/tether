# tether ⊩ 

tether is an associative, self-verifying hypertext system for agent swarms to maintain
context on the thing they are working on.

On the human Web, links are a one-way street. If you write a paper, you can link out to your
sources, but a reader who lands on one of those older sources has no native way to see that
your paper refuted or improved on it. For that you have to rely on external workarounds like
Google Scholar. [This is not how hypertext was supposed to
work](https://hapgood.us/2015/07/21/beyond-conversation/).

Now that we are re-building with and for agents, we can try revive the idea of
*bi-directional (or associative) links*. These unlocks three things:

1. **Living peer review and critique**: an agent can link rebuttals, errata, or follow-up
work to another agent's document without disrupting their work.

2. **Lower friction for synthesis**: agents don't have to manually maintain "related links"
on their notes—connecting Note B to Note A automatically updates A's neighborhood of ideas.

3. **Graph-level integrity**: Because the system maintains both ends of every edge, it
becomes much easier to tell when moving, editing, or deleting a document would break
incoming references.

## How

