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
  def unzip_maybe(zip, dir, dry), do: :zip.extract(zip, if(dry, do: [:memory], else: [{:cwd, dir}]))
  def unzip_memory(zip), do: :zip.extract(zip, [:memory])
  def unzip_get(handle), do: :zip.zip_get(handle)
  def log_stdio(device), do: device |> IO.write(:stdio)
  def say(text), do: IO.write(:stdio, text)
  def bump(table), do: :dets.update_counter(table, :k, 1)
  def shut(table), do: :dets.close(table)
  def checksum(path), do: path |> File.stream!(2048) |> Enum.reduce(0, fn _, n -> n + 1 end)
  def lines(path), do: for(line <- File.stream!(path), do: line)
  def lazy(path), do: File.stream!(path)
  def read_open(path), do: File.open(path, [:read, :binary])
  def var_open(path, modes), do: File.open(path, modes)
  def cap_binwrite, do: &IO.binwrite/2
  def cap_write, do: &IO.write/2
  def cap_open, do: &File.open/2
  def cap_stdout, do: &IO.write/1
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
