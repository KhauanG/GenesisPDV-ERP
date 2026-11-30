using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// A etiqueta de balança com o DV errado (PDV 10.6; F3-B21): "Etiqueta de balança ilegível, bipe de novo", com o bipe de
/// erro e nada incluído.
/// </summary>
public sealed class EtiquetaIlegivelException() : RegraNegocioException(LeitorEtiqueta.MensagemIlegivel);
