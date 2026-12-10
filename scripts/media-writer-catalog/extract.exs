# Media writer catalog: raw syntax extractor.
#
# Reads Elixir source files as data with Code.string_to_quoted/2 and emits
# lexically scoped syntax facts as JSON. It never compiles, evaluates or loads
# the inspected source, and it does not resolve anything: alias expansion,
# pipeline arity, field access, dispatch and writer classification happen in
# scripts/media-writer-catalog.mjs so that logic is testable without Elixir.
#
# Usage: elixir extract.exs <source-root> <file-list> <output.json>
#   <file-list> holds one source-root-relative path per line.

defmodule MediaWriterCatalog.Extract do
  @skip_local ~w(
    __aliases__ __block__ __MODULE__ __ENV__ __CALLER__ __DIR__ __STACKTRACE__ = -> <- . |> & fn case cond with for if unless try receive
    quote unquote unquote_splicing %{} {} % <<>> :: @ when \\ + - * / == != === !== < > <= >= && || ! and or not in ^ | ++ -- <> .. ..// =~ |||
    def defp defmacro defmacrop defdelegate defguard defguardp defmodule defimpl defprotocol defstruct defexception defoverridable
    alias import require use super raise reraise throw sigil_r sigil_s sigil_S sigil_w sigil_W sigil_c sigil_C sigil_D sigil_T sigil_N sigil_U sigil_R
  )a

  def run(root, list_file, out_file) do
    files =
      list_file
      |> File.read!()
      |> String.split("\n", trim: true)

    results = Enum.map(files, &file(root, &1))

    payload = %{
      tool: "scripts/media-writer-catalog/extract.exs",
      elixir: System.version(),
      otp: System.otp_release(),
      kernel_functions:
        Enum.map(Kernel.__info__(:functions) ++ Kernel.__info__(:macros), fn {n, a} -> "#{n}/#{a}" end)
        |> Enum.sort(),
      special_forms:
        Enum.map(Kernel.SpecialForms.__info__(:macros), fn {n, a} -> "#{n}/#{a}" end) |> Enum.sort(),
      files: results
    }

    File.write!(out_file, JSON.encode!(payload))
  end

  def file(root, relative) do
    bytes = File.read!(Path.join(root, relative))
    base = %{
      file: relative,
      sha256: Base.encode16(:crypto.hash(:sha256, bytes), case: :lower),
      bytes: byte_size(bytes)
    }

    case Code.string_to_quoted(bytes, columns: true, file: relative, emit_warnings: false) do
      {:ok, ast} ->
        Map.merge(base, %{parse: "ok"}) |> Map.merge(inspect_ast(ast))

      {:error, {meta, message, token}} ->
        Map.merge(base, %{
          parse: "error",
          error: "#{inspect(message)} #{inspect(token)}",
          line: if(is_list(meta), do: Keyword.get(meta, :line, 0), else: 0)
        })
    end
  end

  def inspect_ast(ast) do
    acc = %{n: 0, scopes: [], modules: [], aliases: [], imports: [], attrs: [], defs: [], sites: []}
    ctx = %{module: nil, scope: nil, function: nil, quote: false}
    acc = walk(ast, ctx, acc)
    acc |> Map.delete(:n) |> Map.new(fn {k, v} -> {k, Enum.reverse(v)} end)
  end

  defp next_id(acc, prefix), do: {prefix <> Integer.to_string(acc.n + 1), %{acc | n: acc.n + 1}}
  defp line(meta), do: Keyword.get(meta, :line, 0)
  defp col(meta), do: Keyword.get(meta, :column, 0)
  defp push(acc, key, value), do: Map.update!(acc, key, &[value | &1])

  defp src(ast) do
    text = ast |> Macro.to_string() |> String.replace(~r/\s+/, " ")
    if String.length(text) > 80, do: String.slice(text, 0, 77) <> "...", else: text
  end

  # Receiver/argument shapes. Nothing here is resolved.
  def form({:__aliases__, _, [{:__MODULE__, _, ctx} | rest]}) when is_atom(ctx) do
    if Enum.all?(rest, &is_atom/1),
      do: %{t: "alias", base: "__MODULE__", segs: Enum.map(rest, &Atom.to_string/1)},
      else: %{t: "expr", src: "<dynamic alias>"}
  end

  def form({:__aliases__, _, [:Elixir | segs]} = ast) do
    if Enum.all?(segs, &is_atom/1),
      do: %{t: "alias", segs: Enum.map(segs, &Atom.to_string/1), absolute: true},
      else: %{t: "expr", src: src(ast)}
  end

  def form({:__aliases__, _, segs} = ast) do
    if Enum.all?(segs, &is_atom/1),
      do: %{t: "alias", segs: Enum.map(segs, &Atom.to_string/1)},
      else: %{t: "expr", src: src(ast)}
  end

  def form({:__MODULE__, _, ctx}) when is_atom(ctx), do: %{t: "alias", base: "__MODULE__", segs: []}

  def form(atom) when is_atom(atom) do
    case Atom.to_string(atom) do
      "Elixir." <> rest -> %{t: "alias", segs: String.split(rest, "."), absolute: true}
      other -> %{t: "atom", v: other}
    end
  end

  def form({:@, _, [{name, _, ctx}]}) when is_atom(name) and is_atom(ctx), do: %{t: "attr", name: Atom.to_string(name)}
  def form({name, _, ctx}) when is_atom(name) and is_atom(ctx), do: %{t: "var", name: Atom.to_string(name)}

  def form({{:., _, [receiver, name]}, _, args}) when is_atom(name) and is_list(args),
    do: %{t: "rcall", recv: form(receiver), name: Atom.to_string(name), argc: length(args)}

  def form({name, _, args}) when is_atom(name) and is_list(args),
    do: %{t: "call", name: Atom.to_string(name), argc: length(args)}

  def form(ast), do: %{t: "expr", src: src(ast)}

  defp literal_atom(atom) when is_atom(atom) and not is_nil(atom) and not is_boolean(atom), do: Atom.to_string(atom)
  defp literal_atom(_), do: nil

  # Remote call names inside arguments: lets the resolver recognise media path
  # helpers passed straight into a filesystem/process sink.
  defp arg_calls(args) do
    {_, found} =
      Macro.prewalk(args, [], fn
        {{:., _, [receiver, name]}, _, a} = node, list when is_atom(name) and is_list(a) ->
          {node, [%{recv: form(receiver), name: Atom.to_string(name)} | list]}

        {name, _, a} = node, list when is_atom(name) and is_list(a) ->
          if name in @skip_local, do: {node, list}, else: {node, [%{local: Atom.to_string(name)} | list]}

        node, list ->
          {node, list}
      end)

    Enum.reverse(found)
  end

  # Literal atoms anywhere in the arguments (file open modes, :memory targets).
  defp arg_atoms(args) do
    {_, found} =
      Macro.prewalk(args, [], fn
        atom, list when is_atom(atom) and not is_nil(atom) and not is_boolean(atom) -> {atom, [Atom.to_string(atom) | list]}
        node, list -> {node, list}
      end)

    found |> Enum.reject(&String.starts_with?(&1, "Elixir.")) |> Enum.uniq() |> Enum.sort()
  end

  defp head({:when, _, [first | _]}), do: head(first)

  defp head({name, meta, args}) when is_atom(name) and is_list(args) do
    defaults = Enum.count(args, &match?({:\\, _, _}, &1))
    {Atom.to_string(name), length(args) - defaults, length(args), meta}
  end

  defp head({name, meta, ctx}) when is_atom(name) and is_atom(ctx), do: {Atom.to_string(name), 0, 0, meta}
  defp head(_), do: {"<dynamic>", -1, -1, []}

  defp module_name(raw, ctx) do
    case raw do
      %{t: "alias", base: "__MODULE__", segs: segs} when ctx.module != nil ->
        {Enum.join([ctx.module | segs], "."), nil}

      %{t: "alias", segs: segs, absolute: true} ->
        {Enum.join(segs, "."), nil}

      %{t: "alias", segs: [first | _] = segs} when ctx.module != nil ->
        {ctx.module <> "." <> Enum.join(segs, "."), first}

      %{t: "alias", segs: segs} ->
        {Enum.join(segs, "."), nil}

      %{t: "atom", v: v} ->
        {v, nil}

      _ ->
        {"<dynamic>", nil}
    end
  end

  defp enter_module(meta, name_ast, body, ctx, acc, kind) do
    raw = form(name_ast)
    {full, implicit} = module_name(raw, ctx)
    {scope, acc} = next_id(acc, "m")

    acc =
      acc
      |> push(:scopes, %{id: scope, kind: "module", module: full, parent: ctx.scope, line: line(meta)})
      |> push(:modules, %{name: full, kind: kind, raw: raw, scope: scope, parent: ctx.scope, line: line(meta)})

    acc =
      if implicit,
        do: push(acc, :aliases, %{scope: ctx.scope, line: line(meta), as: implicit, target: %{t: "alias", segs: [ctx.module, implicit] |> Enum.flat_map(&String.split(&1, ".")), absolute: true}, implicit: true}),
        else: acc

    walk(body, %{ctx | module: full, scope: scope, function: nil}, acc)
  end

  defp alias_entries({{:., _, [base, :{}]}, _, children}, _opts) do
    base_form = form(base)

    Enum.flat_map(children, fn child ->
      case {base_form, form(child)} do
        {%{t: "alias"} = b, %{t: "alias", segs: segs}} ->
          [%{as: List.last(segs), target: %{b | segs: b.segs ++ segs}}]

        _ ->
          [%{as: nil, target: %{t: "expr", src: src(child)}}]
      end
    end)
  end

  defp alias_entries(target, opts) do
    f = form(target)

    as =
      case Keyword.get(opts, :as) do
        nil ->
          case f do
            %{t: "alias", segs: []} -> nil
            %{t: "alias", segs: segs} -> List.last(segs)
            _ -> nil
          end

        value ->
          case form(value) do
            %{t: "alias", segs: [one]} -> one
            _ -> nil
          end
      end

    [%{as: as, target: f}]
  end

  defp kw(list) when is_list(list) do
    if Enum.all?(list, &match?({k, _} when is_atom(k), &1)), do: list, else: []
  end

  defp kw(_), do: []

  defp site(acc, ctx, meta, fields) do
    push(
      acc,
      :sites,
      Map.merge(
        %{l: line(meta), c: col(meta), s: ctx.scope, m: ctx.module, f: ctx.function, q: ctx.quote},
        fields
      )
    )
  end

  # --- walker -----------------------------------------------------------------

  def walk({:defmodule, meta, [name, kwbody]}, ctx, acc),
    do: enter_module(meta, name, Keyword.get(kw(kwbody), :do), ctx, acc, "defmodule")

  def walk({:defprotocol, meta, [name, kwbody]}, ctx, acc),
    do: enter_module(meta, name, Keyword.get(kw(kwbody), :do), ctx, acc, "defprotocol")

  def walk({:defimpl, meta, [proto | rest]}, ctx, acc) do
    opts = Enum.flat_map(rest, &kw/1)
    for_name = Keyword.get(opts, :for)

    name_ast =
      case {form(proto), for_name && form(for_name)} do
        {%{t: "alias", segs: p}, %{t: "alias", segs: f}} -> {:__aliases__, [], Enum.map(p ++ f, &String.to_atom/1)}
        _ -> :"<dynamic-impl>"
      end

    enter_module(meta, name_ast, Keyword.get(opts, :do), %{ctx | module: nil}, acc, "defimpl")
    |> then(fn acc -> walk(for_name, ctx, acc) end)
  end

  def walk({kind, meta, [first | rest]}, ctx, acc)
      when kind in [:def, :defp, :defmacro, :defmacrop, :defguard, :defguardp] do
    {name, min, max, _} = head(first)
    {scope, acc} = next_id(acc, "d")
    fun = "#{name}/#{max}"

    acc =
      acc
      |> push(:scopes, %{id: scope, kind: "def", module: ctx.module, parent: ctx.scope, line: line(meta)})
      |> push(:defs, %{module: ctx.module, name: name, kind: Atom.to_string(kind), min: min, max: max, line: line(meta), scope: scope, q: ctx.quote})

    walk([first | rest], %{ctx | scope: scope, function: fun}, acc)
  end

  def walk({:defdelegate, meta, [first, opts]} = node, ctx, acc) do
    {name, min, max, _} = head(first)
    opts = kw(opts)

    acc =
      push(acc, :defs, %{
        module: ctx.module, name: name, kind: "defdelegate", min: min, max: max, line: line(meta), scope: ctx.scope, q: ctx.quote,
        to: form(Keyword.get(opts, :to)), as: literal_atom(Keyword.get(opts, :as))
      })

    _ = node
    acc
  end

  def walk({:alias, meta, [target | rest]}, ctx, acc) do
    opts = Enum.flat_map(rest, &kw/1)

    Enum.reduce(alias_entries(target, opts), acc, fn entry, acc ->
      push(acc, :aliases, Map.merge(entry, %{scope: ctx.scope, line: line(meta), implicit: false, q: ctx.quote}))
    end)
  end

  def walk({kind, meta, [target | rest]}, ctx, acc) when kind in [:import, :require, :use] do
    opts = Enum.flat_map(rest, &kw/1)
    only = Keyword.get(opts, :only)

    only =
      case only do
        list when is_list(list) -> Enum.flat_map(list, fn {n, a} when is_atom(n) and is_integer(a) -> ["#{n}/#{a}"]; _ -> [] end)
        atom when is_atom(atom) and not is_nil(atom) -> Atom.to_string(atom)
        _ -> nil
      end

    arg = case rest do [a | _] when is_atom(a) -> literal_atom(a); _ -> nil end

    acc =
      push(acc, :imports, %{kind: Atom.to_string(kind), scope: ctx.scope, line: line(meta), target: form(target), only: only, arg: arg, q: ctx.quote})
    walk(rest, ctx, acc)
  end

  def walk({:@, meta, [{name, _, [value]}]}, ctx, acc) when is_atom(name) do
    acc =
      case {name, value} do
        {:callback, spec} -> push(acc, :attrs, %{module: ctx.module, name: "callback", line: line(meta), callback: callback(spec)})
        {:macrocallback, spec} -> push(acc, :attrs, %{module: ctx.module, name: "callback", line: line(meta), callback: callback(spec)})
        {n, v} when n in [:doc, :moduledoc, :spec, :type, :typep, :opaque, :typedoc] -> _ = v; acc
        {n, v} -> push(acc, :attrs, %{module: ctx.module, name: Atom.to_string(n), line: line(meta), value: form(v)})
      end

    if name in [:doc, :moduledoc, :spec, :type, :typep, :opaque, :typedoc, :callback, :macrocallback],
      do: acc,
      else: walk(value, ctx, acc)
  end

  def walk({:quote, _, args}, ctx, acc), do: walk(args, %{ctx | quote: true}, acc)

  # `for x <- File.stream!(path)` consumes the stream as a source (a read).
  def walk({:for, _meta, args}, ctx, acc) when is_list(args) do
    Enum.reduce(args, acc, fn
      {:<-, _, [pattern, enum]}, acc ->
        enum_ctx = if file_stream?(enum), do: Map.put(ctx, :read_node, enum), else: ctx
        walk(enum, enum_ctx, walk(pattern, ctx, acc))

      arg, acc ->
        walk(arg, ctx, acc)
    end)
  end

  def walk({:|>, _meta, [lhs, rhs]}, ctx, acc) do
    tail = case lhs do {:|>, _, [_, last]} -> last; other -> other end
    lhs_ctx = if enum_call?(rhs) and file_stream?(tail), do: Map.put(ctx, :read_node, tail), else: ctx
    acc = walk(lhs, lhs_ctx, acc)
    walk_call(rhs, ctx, acc, true)
  end

  def walk({:&, meta, [{:/, _, [{{:., _, [receiver, name]}, _, []}, arity]}]}, ctx, acc)
      when is_atom(name) and is_integer(arity) do
    acc = site(acc, ctx, meta, %{k: "capture", r: form(receiver), n: Atom.to_string(name), a: arity, p: false, np: false})
    walk(receiver, ctx, acc)
  end

  def walk({:&, meta, [{:/, _, [{name, _, nctx}, arity]}]}, ctx, acc)
      when is_atom(name) and is_atom(nctx) and is_integer(arity) do
    site(acc, ctx, meta, %{k: "local-capture", n: Atom.to_string(name), a: arity, p: false, np: false})
  end

  def walk(node, ctx, acc) when is_tuple(node) and tuple_size(node) == 3, do: walk_call(node, ctx, acc, false)
  def walk(list, ctx, acc) when is_list(list), do: Enum.reduce(list, acc, &walk(&1, ctx, &2))
  def walk({a, b}, ctx, acc), do: walk(b, ctx, walk(a, ctx, acc))
  def walk(_, _ctx, acc), do: acc

  defp callback({:when, _, [spec | _]}), do: callback(spec)
  defp callback({:"::", _, [{name, _, args}, _]}) when is_atom(name), do: "#{name}/#{if is_list(args), do: length(args), else: 0}"
  defp callback(_), do: nil

  # A call node (remote, anonymous or local). `piped` adds the |> argument in
  # the resolver; the explicit source count is always kept.
  defp walk_call({{:., meta, [receiver, name]}, cmeta, args}, ctx, acc, piped) when is_atom(name) and is_list(args) do
    r = form(receiver)

    fields = %{k: "remote", r: r, n: Atom.to_string(name), a: length(args), p: piped, np: Keyword.get(cmeta, :no_parens, false)}

    fields =
      case args do
        [first | _] -> Map.put(fields, :a0, form(first))
        _ -> fields
      end

    fields =
      case {r, Atom.to_string(name), args} do
        {%{t: t}, _, _} when t in ["alias", "atom"] ->
          fields
          |> Map.put(:ac, arg_calls(args))
          |> Map.put(:atoms, arg_atoms(args))
          |> then(fn f -> case args do [_, second | _] -> Map.put(f, :a1, form(second)); _ -> f end end)
          |> Map.put(:as, Enum.map(args, &shape/1))
        _ -> fields
      end

    fields = maybe_apply(fields, r, name, args)
    fields = if Map.get(ctx, :write_target), do: Map.put(fields, :wt, true), else: fields
    node = {{:., meta, [receiver, name]}, cmeta, args}
    fields = if Map.get(ctx, :read_node) == node, do: Map.put(fields, :rd, true), else: fields
    ctx = ctx |> Map.delete(:write_target) |> then(fn c -> if Map.get(c, :read_node) == node, do: Map.delete(c, :read_node), else: c end)
    acc = site(acc, ctx, cmeta, fields)
    acc = walk(receiver, ctx, acc)

    # Enum/Stream calls: an explicit File.stream! enumerable (first argument) is
    # read; the collectable of Enum.into/Stream.into is a write target.
    enum? = enum_call?(node)
    collectable = if piped, do: 0, else: 1

    args
    |> Enum.with_index()
    |> Enum.reduce(acc, fn {arg, index}, acc ->
      cond do
        enum? and name == :into and index == collectable and file_stream?(arg) -> walk(arg, Map.put(ctx, :write_target, true), acc)
        enum? and not piped and index == 0 and file_stream?(arg) -> walk(arg, Map.put(ctx, :read_node, arg), acc)
        true -> walk(arg, ctx, acc)
      end
    end)
  end


  defp walk_call({{:., _, [fun]}, cmeta, args}, ctx, acc, piped) when is_list(args) do
    acc = site(acc, ctx, cmeta, %{k: "fun-call", r: form(fun), n: nil, a: length(args), p: piped, np: false})
    walk([fun | args], ctx, acc)
  end

  defp walk_call({name, cmeta, args} = node, ctx, acc, piped) when is_atom(name) and is_list(args) do
    if name in @skip_local or (String.starts_with?(Atom.to_string(name), "sigil_")) do
      walk_special(node, ctx, acc)
    else
      fields = %{k: "local", n: Atom.to_string(name), a: length(args), p: piped, np: false}
      fields = case args do [first | _] -> Map.put(fields, :a0, form(first)); _ -> fields end
      fields = maybe_apply(fields, nil, name, args)
      acc = site(acc, ctx, cmeta, fields)
      walk(args, ctx, acc)
    end
  end

  defp walk_call(node, ctx, acc, piped) when is_tuple(node) and tuple_size(node) == 3 do
    if piped do
      acc = site(acc, ctx, [], %{k: "pipe-target", r: form(node), n: nil, a: 0, p: true, np: false})
      walk_special(node, ctx, acc)
    else
      walk_special(node, ctx, acc)
    end
  end

  defp walk_call(other, ctx, acc, _piped), do: walk(other, ctx, acc)

  defp enum_call?({{:., _, [{:__aliases__, _, [mod]}, name]}, _, args}) when mod in [:Enum, :Stream] and is_atom(name) and is_list(args), do: true
  defp enum_call?(_), do: false

  defp file_stream?({{:., _, [{:__aliases__, _, [:File]}, :stream!]}, _, args}) when is_list(args), do: true
  defp file_stream?(_), do: false

  # Literal shape of an argument: only literal lists/atoms/numbers/strings are
  # trusted to prove a destination safe; everything else stays runtime.
  def shape(list) when is_list(list) do
    elements =
      Enum.map(list, fn
        atom when is_atom(atom) -> {:atom, Atom.to_string(atom)}
        {key, _} when is_atom(key) -> {:key, Atom.to_string(key)}
        {:{}, _, [key | _]} when is_atom(key) -> {:key, Atom.to_string(key)}
        _ -> :dynamic
      end)

    %{t: "list",
      atoms: for({:atom, a} <- elements, do: a),
      keys: for({:key, k} <- elements, do: k),
      dyn: Enum.member?(elements, :dynamic)}
  end

  def shape(value) when is_integer(value) or is_float(value), do: %{t: "number"}
  def shape(value) when is_binary(value), do: %{t: "string"}
  def shape(value), do: form(value)

  defp walk_special({_name, _meta, args}, ctx, acc) when is_list(args), do: walk(args, ctx, acc)
  defp walk_special({a, _meta, b}, ctx, acc), do: walk(b, ctx, walk(a, ctx, acc))

  defp maybe_apply(fields, receiver, name, args) when name in [:apply] do
    kernel? = receiver == nil or receiver in [%{t: "alias", segs: ["Kernel"]}, %{t: "atom", v: "erlang"}]

    case {kernel?, args} do
      {true, [m, f, a]} ->
        Map.put(fields, :apply, %{m: form(m), f: literal_atom(f), n: if(is_list(a), do: length(a), else: nil)})

      {true, [fun, a]} ->
        Map.put(fields, :apply, %{fun: form(fun), n: if(is_list(a), do: length(a), else: nil)})

      _ ->
        fields
    end
  end

  defp maybe_apply(fields, _receiver, _name, _args), do: fields
end

case System.argv() do
  [root, list_file, out_file] -> MediaWriterCatalog.Extract.run(root, list_file, out_file)
  _ -> raise "usage: elixir extract.exs <source-root> <file-list> <output.json>"
end
