# Extractor self-test input for scripts/media-writer-catalog.mjs generate.
# Parsed as data only; never compiled. The raise proves no body executes.
defmodule SelfTest.Media.Store do
  raise "inspected source must never execute"
  alias SelfTest.Media.{Renditions, Blobstore}
  alias SelfTest.Media.Paths, as: P
  @backend Blobstore.Local

  def finish(file), do: file |> Renditions.promote(P.root(), :tmp)
  def pinned(path), do: @backend.put(path)
  def dynamic(mod, path), do: mod.put(path)
  def field(ctx), do: ctx.put
  def literal(path), do: apply(Renditions, :promote, [path, 1, 2])
  def explicit(path), do: Elixir.SelfTest.Media.Renditions.promote(path, 1, 2)
  def journal(path), do: File.open(path, [:append])
  def capture, do: &File.rm/1
  def collect(chunks, path), do: chunks |> Enum.into(File.stream!(path))
  def tarball(path, files), do: :erl_tar.create(path, files, [:compressed])
  def wide(path), do: File.open(path, [:a, :b, :binary, :c, :charlist, :compressed, :d, :delayed_write, :e, :f, :g, :raw, :read_ahead, :ram, :sync, :utf8, :write])

  defmodule Nested do
    def go(path), do: Renditions.promote(path, 1, 2)
  end
end

defmodule SelfTest.Media.Renditions do
  def promote(a, b, c), do: File.rename(a, Path.join(b, c))
end

defmodule SelfTest.Media.Blobstore.Local do
  def put(path), do: File.write(path, "")
end
