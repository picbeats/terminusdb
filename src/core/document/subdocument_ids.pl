:- module('document/subdocument_ids', [release_generated_ids/4]).

/** <module> Ids of subdocuments in an edited document
 *
 * Lexical, Hash and ValueHash ids follow from content, and inside a List or
 * Array from position, so an edit can invalidate them. Random and UuidV7 ids
 * identify a subdocument wherever it moves inside its field.
 */

:- use_module(core(util)).
:- use_module(core(document/json), [database_prefixes/2, document_set_field/3, prefix_expand_schema/3]).
:- use_module(core(document/patch), [values_equal/2]).
:- use_module(core(document/schema), [is_subdocument/2, key_descriptor/4]).

:- use_module(library(apply)).
:- use_module(library(assoc)).
:- use_module(library(lists)).
:- use_module(library(yall)).

%% release_generated_ids(+Transaction, +Stored, +Edited, -Released) is det.
%
%  Removes the ids that the write path must generate again for Edited.
release_generated_ids(Transaction, Stored, Edited, Released) :-
    database_prefixes(Transaction, Prefixes),
    Schema = schema(Transaction, Prefixes),
    findall(Id-stored(Position, Subdocument),
            stored_subdocument(Schema, Stored, Id, Position, Subdocument),
            Pairs),
    foldl([Id-Value,In,Out]>>put_assoc(Id, In, Value, Out), Pairs, t, Originals),
    release_fields(Schema, Originals, kept, Edited, Released).

stored_subdocument(Schema, Document, Id, Position, Subdocument) :-
    get_dict(Field, Document, Value),
    field_member(Schema, Document, Field, Value, Member_Position, Member),
    subdocument_key(Schema, Member, _Key),
    (   get_dict('@id', Member, Member_Id),
        atom_string(Id, Member_Id),
        Position = Member_Position,
        Subdocument = Member
    ;   stored_subdocument(Schema, Member, Id, Position, Subdocument)
    ).

field_member(Schema, Document, Field, Value, Position, Member) :-
    (   is_list(Value)
    ->  field_order(Schema, Document, Field, Order),
        list_member(Value, Order, [Field], Position, Member)
    ;   Position = [Field],
        Member = Value
    ).

list_member(Values, Order, Path, Position, Member) :-
    nth0(Index, Values, Value),
    element_position(Order, Index, Path, Element_Path),
    (   is_list(Value)
    ->  list_member(Value, Order, Element_Path, Position, Member)
    ;   Position = Element_Path,
        Member = Value
    ).

field_order(schema(Transaction, _Prefixes), Document, Field, Order) :-
    (   document_set_field(Transaction, Document, Field)
    ->  Order = unordered
    ;   Order = ordered
    ).

element_position(unordered, _Index, Path, Path).
element_position(ordered, Index, Path, [Index|Path]).

subdocument_key(schema(Transaction, Prefixes), Value, Key) :-
    is_dict(Value),
    get_dict('@type', Value, Type),
    prefix_expand_schema(Type, Prefixes, Class),
    is_subdocument(Transaction, Class),
    key_descriptor(Transaction, Prefixes, Class, Key),
    !.

%  Parent is `kept` or `regenerated`: a generated id embeds the id of its parent.
release_fields(Schema, Originals, Parent, Document, Released) :-
    dict_pairs(Document, Tag, Pairs),
    maplist({Schema, Originals, Parent, Document}/[Field-Value,Field-Released_Value]>>
            release_field(Schema, Originals, Parent, Document, Field, Value, Released_Value),
            Pairs,
            Released_Pairs),
    dict_pairs(Released, Tag, Released_Pairs).

release_field(Schema, Originals, Parent, Document, Field, Value, Released) :-
    (   is_list(Value)
    ->  field_order(Schema, Document, Field, Order),
        release_elements(Value, 0, Order, Schema, Originals, Parent, [Field], Released)
    ;   release_value(Schema, Originals, Parent, [Field], Value, Released)
    ).

release_elements([], _Index, _Order, _Schema, _Originals, _Parent, _Path, []).
release_elements([Value|Values], Index, Order, Schema, Originals, Parent, Path, [Released|Rest]) :-
    element_position(Order, Index, Path, Position),
    (   is_list(Value)
    ->  release_elements(Value, 0, Order, Schema, Originals, Parent, Position, Released)
    ;   release_value(Schema, Originals, Parent, Position, Value, Released)
    ),
    Next is Index + 1,
    release_elements(Values, Next, Order, Schema, Originals, Parent, Path, Rest).

release_value(Schema, Originals, Parent, Position, Value, Released) :-
    subdocument_key(Schema, Value, Key),
    !,
    subdocument_id_outcome(Key, Schema, Originals, Parent, Position, Value, Outcome, Submit),
    release_fields(Schema, Originals, Outcome, Value, Released_Fields),
    (   Submit = omit_id,
        del_dict('@id', Released_Fields, _, Released)
    ->  true
    ;   Released = Released_Fields
    ).
release_value(_Schema, _Originals, _Parent, _Position, Value, Value).

subdocument_id_outcome(uuid_v7(_), _Schema, _Originals, _Parent, _Position, _Value, kept, submit_id) :-
    !.
subdocument_id_outcome(Key, _Schema, _Originals, Parent, _Position, _Value, Parent, Submit) :-
    memberchk(Key, [random(_), base(_)]),
    !,
    (   Parent = kept
    ->  Submit = submit_id
    ;   Submit = omit_id
    ).
subdocument_id_outcome(Key, Schema, Originals, Parent, Position, Value, Outcome, omit_id) :-
    (   get_dict('@id', Value, Value_Id),
        atom_string(Id, Value_Id),
        get_assoc(Id, Originals, stored(Stored_Position, Stored)),
        same_generated_id(Key, Schema, Parent, Stored_Position-Stored, Position-Value)
    ->  Outcome = kept
    ;   Outcome = regenerated
    ).

same_generated_id(value_hash(_), _Schema, _Parent, _-Stored, _-Value) :-
    values_equal(Stored, Value).
same_generated_id(lexical(_, Fields), Schema, kept, Position-Stored, Position-Value) :-
    same_key_values(Schema, Fields, Stored, Value).
same_generated_id(hash(_, Fields), Schema, kept, Position-Stored, Position-Value) :-
    same_key_values(Schema, Fields, Stored, Value).

same_key_values(Schema, Fields, Stored, Value) :-
    key_values(Schema, Fields, Stored, Stored_Values),
    key_values(Schema, Fields, Value, Values),
    values_equal(Stored_Values, Values).

key_values(schema(_Transaction, Prefixes), Fields, Document, Key_Values) :-
    maplist({Prefixes}/[Field,Expanded]>>prefix_expand_schema(Field, Prefixes, Expanded),
            Fields, Key_Fields),
    dict_pairs(Document, _, Pairs),
    include({Prefixes, Key_Fields}/[Name-Value]>>(
                Value \== null,
                prefix_expand_schema(Name, Prefixes, Expanded),
                memberchk(Expanded, Key_Fields)
            ),
            Pairs,
            Key_Pairs),
    dict_pairs(Key_Values, key, Key_Pairs).
